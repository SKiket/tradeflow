import type { SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";

import { expireStaleHolds } from "@/lib/bookings/holds";
import {
  sendBookingCancelledMessages,
  sendBookingConfirmation,
} from "@/lib/bookings/messages";
import { findPaymentIntentTransferId } from "@/lib/orders/refund-order";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export const AUTO_REFUND_NOTE = "auto-refunded: slot taken";
export const REVERSAL_FAILED_NOTE = "transfer reversal failed";
export const SYSTEM_NOTE_SEPARATOR = "\n---\n";
const NOTES_MAX = 500;

export function notesHaveMarker(
  notes: string | null | undefined,
  marker: string,
): boolean {
  return typeof notes === "string" && notes.includes(marker);
}

export function appendSystemNote(
  notes: string | null | undefined,
  marker: string,
): string {
  const current = notes?.trim() ?? "";
  if (current.includes(marker)) return current.slice(0, NOTES_MAX);
  const next = current ? `${current}${SYSTEM_NOTE_SEPARATOR}${marker}` : marker;
  return next.slice(0, NOTES_MAX);
}

export type BookingPaymentResult = {
  handled: boolean;
  bookingId: string | null;
  action: string;
};

function bookingIdFromSession(session: Stripe.Checkout.Session): string | null {
  const id = session.metadata?.booking_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function sessionHasBookingId(
  session: Stripe.Checkout.Session,
): boolean {
  return bookingIdFromSession(session) != null;
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  if (typeof session.payment_intent === "string" && session.payment_intent) {
    return session.payment_intent;
  }
  if (
    session.payment_intent &&
    typeof session.payment_intent === "object" &&
    "id" in session.payment_intent
  ) {
    return session.payment_intent.id;
  }
  return null;
}

async function loadBooking(supabase: SupabaseClient, bookingId: string) {
  const { data } = await supabase
    .from("bookings")
    .select(
      "id, business_id, provider_id, starts_at, ends_at, status, hold_expires_at, paid_pence, notes, seller_transfer_pence, stripe_payment_intent_id, booking_ref",
    )
    .eq("id", bookingId)
    .maybeSingle();
  return data;
}

async function confirmPaid(
  supabase: SupabaseClient,
  bookingId: string,
  session: Stripe.Checkout.Session,
): Promise<BookingPaymentResult> {
  const amount = Math.max(0, Math.trunc(Number(session.amount_total ?? 0)));
  const pi = paymentIntentId(session);
  const { data: updated, error } = await supabase
    .from("bookings")
    .update({
      status: "confirmed",
      paid_pence: amount,
      stripe_payment_intent_id: pi,
      hold_expires_at: null,
    })
    .eq("id", bookingId)
    .eq("status", "pending_payment")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("[booking-payment] confirm failed", { bookingId, error: error.message });
    return { handled: false, bookingId, action: "confirm_error" };
  }
  if (updated) {
    console.info("[booking-payment] confirmed", { bookingId, session: session.id });
    await notifyConfirmed(bookingId);
    return { handled: true, bookingId, action: "confirmed" };
  }

  const current = await loadBooking(supabase, bookingId);
  if (current?.status === "confirmed") {
    await notifyConfirmed(bookingId);
    return { handled: true, bookingId, action: "already_confirmed" };
  }
  return { handled: true, bookingId, action: "not_pending" };
}

async function recordReversalFailure(params: {
  supabase: SupabaseClient;
  booking: {
    id: string;
    booking_ref: string;
    notes: string | null;
  };
  paymentIntent: string;
  refundId: string;
  reason: string;
}): Promise<void> {
  const latest = await loadBooking(params.supabase, params.booking.id);
  const notes = appendSystemNote(latest?.notes ?? params.booking.notes, REVERSAL_FAILED_NOTE);
  const { error } = await params.supabase
    .from("bookings")
    .update({ notes })
    .eq("id", params.booking.id);
  if (error) {
    console.error("[booking-payment] could not store transfer reversal failure", {
      bookingId: params.booking.id,
      error: error.message,
    });
  }
  console.error("[booking-payment] late refund transfer reversal FAILED", {
    bookingId: params.booking.id,
    bookingRef: params.booking.booking_ref,
    paymentIntent: params.paymentIntent,
    refundId: params.refundId,
    error: params.reason,
  });
  Sentry.captureMessage("Booking late refund transfer reversal failed", {
    level: "warning",
    tags: { event: "booking_late_transfer_reversal" },
    fingerprint: ["booking_late_transfer_reversal"],
    extra: {
      bookingId: params.booking.id,
      bookingRef: params.booking.booking_ref,
      paymentIntent: params.paymentIntent,
      refundId: params.refundId,
      error: params.reason,
    },
  });
}

async function refundLatePayment(params: {
  supabase: SupabaseClient;
  booking: {
    id: string;
    booking_ref: string;
    seller_transfer_pence: number | null;
    stripe_payment_intent_id: string | null;
    notes: string | null;
  };
  session: Stripe.Checkout.Session;
}): Promise<void> {
  const pi =
    paymentIntentId(params.session) ?? params.booking.stripe_payment_intent_id;
  if (!pi) {
    console.error("[booking-payment] late refund missing payment intent", {
      bookingId: params.booking.id,
      session: params.session.id,
    });
    return;
  }

  const stripe = getStripe();
  const amount = Math.max(0, Math.trunc(Number(params.session.amount_total ?? 0)));
  // Fixed destination transfer: refund the buyer without reverse_transfer,
  // then reverse the stored seller_transfer_pence so the platform is not out of pocket.
  const refund = await stripe.refunds.create(
    {
      payment_intent: pi,
      amount: amount > 0 ? amount : undefined,
      reason: "requested_by_customer",
      metadata: {
        booking_id: params.booking.id,
        booking_ref: params.booking.booking_ref,
        purpose: "booking_late_slot_taken",
      },
    },
    { idempotencyKey: `booking-late-refund:${params.booking.id}` },
  );

  const reversalPence = Math.max(0, Number(params.booking.seller_transfer_pence ?? 0));
  if (reversalPence > 0) {
    try {
      const transferId = await findPaymentIntentTransferId(stripe, pi);
      if (!transferId) {
        await recordReversalFailure({
          supabase: params.supabase,
          booking: params.booking,
          paymentIntent: pi,
          refundId: refund.id,
          reason: "transfer missing",
        });
      } else {
        await stripe.transfers.createReversal(
          transferId,
          {
            amount: reversalPence,
            description: `Jelillow booking late refund ${params.booking.booking_ref}`,
            metadata: {
              booking_id: params.booking.id,
              booking_ref: params.booking.booking_ref,
              stripe_refund_id: refund.id,
              purpose: "booking_late_transfer_reversal",
            },
          },
          { idempotencyKey: `booking-late-reversal:${refund.id}` },
        );
      }
    } catch (caught) {
      await recordReversalFailure({
        supabase: params.supabase,
        booking: params.booking,
        paymentIntent: pi,
        refundId: refund.id,
        reason: caught instanceof Error ? caught.message : String(caught),
      });
    }
  }

  console.info("[booking-payment] late payment auto-refunded; slot taken", {
    bookingId: params.booking.id,
    bookingRef: params.booking.booking_ref,
    refundId: refund.id,
    amount,
  });
}

async function handleLatePaid(
  supabase: SupabaseClient,
  booking: NonNullable<Awaited<ReturnType<typeof loadBooking>>>,
  session: Stripe.Checkout.Session,
): Promise<BookingPaymentResult> {
  if (
    booking.status === "cancelled" &&
    notesHaveMarker(booking.notes, AUTO_REFUND_NOTE)
  ) {
    return { handled: true, bookingId: booking.id, action: "already_refunded" };
  }
  if (booking.status === "confirmed") {
    await notifyConfirmed(booking.id);
    return { handled: true, bookingId: booking.id, action: "already_confirmed" };
  }

  await expireStaleHolds(supabase, booking.provider_id as string);

  const amount = Math.max(0, Math.trunc(Number(session.amount_total ?? 0)));
  const pi = paymentIntentId(session);
  const { error: reviveError } = await supabase
    .from("bookings")
    .update({
      status: "confirmed",
      paid_pence: amount,
      stripe_payment_intent_id: pi,
      hold_expires_at: null,
    })
    .eq("id", booking.id)
    .eq("status", "expired");

  if (!reviveError) {
    console.info("[booking-payment] late payment revived; slot still free", {
      bookingId: booking.id,
      session: session.id,
    });
    await notifyConfirmed(booking.id);
    return { handled: true, bookingId: booking.id, action: "revived" };
  }

  if (!/exclusion|bookings_no_double_booking/i.test(reviveError.message)) {
    console.error("[booking-payment] late revive failed", {
      bookingId: booking.id,
      error: reviveError.message,
    });
    return { handled: false, bookingId: booking.id, action: "revive_error" };
  }

  await refundLatePayment({ supabase, booking, session });
  const latest = await loadBooking(supabase, booking.id);
  await supabase
    .from("bookings")
    .update({
      status: "cancelled",
      notes: appendSystemNote(latest?.notes ?? booking.notes, AUTO_REFUND_NOTE),
      paid_pence: amount,
      stripe_payment_intent_id: pi,
      hold_expires_at: null,
      cancelled_at: new Date().toISOString(),
      cancelled_by: "system",
      refunded_pence: amount,
      refund_status: "done",
    })
    .eq("id", booking.id);

  const { syncQuoteAfterBookingCancel } = await import("@/lib/quotes/booking-hooks");
  await syncQuoteAfterBookingCancel(booking.id, supabase);

  try {
    await sendBookingCancelledMessages(booking.id, {
      supabase,
      cancelledBy: "system",
      refundPence: amount,
    });
  } catch (caught) {
    console.error("[booking-payment] cancel message failed", {
      bookingId: booking.id,
      error: caught instanceof Error ? caught.message : String(caught),
    });
  }

  return { handled: true, bookingId: booking.id, action: "auto_refunded" };
}

async function notifyConfirmed(bookingId: string): Promise<void> {
  try {
    const { markQuoteBookedFromBooking } = await import("@/lib/quotes/booking-hooks");
    await markQuoteBookedFromBooking(bookingId);
    await sendBookingConfirmation(bookingId);
  } catch (caught) {
    console.error("[booking-payment] confirmation send failed", {
      bookingId,
      error: caught instanceof Error ? caught.message : String(caught),
    });
  }
}

export async function handleBookingCheckoutPaid(
  session: Stripe.Checkout.Session,
): Promise<BookingPaymentResult> {
  const bookingId = bookingIdFromSession(session);
  if (!bookingId) return { handled: false, bookingId: null, action: "no_booking_id" };

  const supabase = createAdminClient();
  const booking = await loadBooking(supabase, bookingId);
  if (!booking) {
    console.info("[booking-payment] paid session for unknown booking", {
      bookingId,
      session: session.id,
    });
    return { handled: true, bookingId, action: "missing_booking" };
  }

  if (session.payment_status && session.payment_status !== "paid") {
    return { handled: true, bookingId, action: "not_paid_yet" };
  }

  if (booking.status === "pending_payment") {
    return confirmPaid(supabase, bookingId, session);
  }
  if (booking.status === "expired") {
    return handleLatePaid(supabase, booking, session);
  }
  if (
    booking.status === "cancelled" &&
    notesHaveMarker(booking.notes, AUTO_REFUND_NOTE)
  ) {
    return { handled: true, bookingId, action: "already_refunded" };
  }
  if (booking.status === "confirmed") {
    await notifyConfirmed(bookingId);
    return { handled: true, bookingId, action: "already_confirmed" };
  }
  return { handled: true, bookingId, action: `ignored_${booking.status}` };
}

export async function handleBookingCheckoutFailed(
  session: Stripe.Checkout.Session,
  options?: { paymentFailed?: boolean },
): Promise<BookingPaymentResult> {
  const bookingId = bookingIdFromSession(session);
  if (!bookingId) return { handled: false, bookingId: null, action: "no_booking_id" };

  const supabase = createAdminClient();
  const patch: Record<string, unknown> = {
    status: "expired",
    hold_expires_at: null,
  };
  if (options?.paymentFailed) {
    patch.payment_failed_at = new Date().toISOString();
  }

  const { data } = await supabase
    .from("bookings")
    .update(patch)
    .eq("id", bookingId)
    .eq("status", "pending_payment")
    .select("id")
    .maybeSingle();

  console.info("[booking-payment] hold released", {
    bookingId,
    session: session.id,
    expired: Boolean(data),
    paymentFailed: Boolean(options?.paymentFailed),
  });
  return {
    handled: true,
    bookingId,
    action: data ? "expired" : "already_closed",
  };
}
