import type { SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";

import {
  refundDecision,
  type CancelledBy,
} from "@/lib/bookings/cancellation";
import {
  sendBookingCancelledMessages,
  type BookingSend,
} from "@/lib/bookings/messages";
import { findPaymentIntentTransferId } from "@/lib/orders/refund-order";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export type CancelBookingResult = {
  ok: boolean;
  action: string;
  refundPence: number;
  refundStatus: string;
  reason: string;
};

type BookingCancelRow = {
  id: string;
  business_id: string;
  status: string;
  starts_at: string;
  paid_pence: number;
  seller_transfer_pence: number | null;
  stripe_payment_intent_id: string | null;
  booking_ref: string;
  refund_status: string;
  refunded_pence: number;
  cancelled_by: string | null;
};

async function loadCancelBooking(
  supabase: SupabaseClient,
  bookingId: string,
  businessId?: string,
): Promise<BookingCancelRow | null> {
  let query = supabase
    .from("bookings")
    .select(
      "id, business_id, status, starts_at, paid_pence, seller_transfer_pence, stripe_payment_intent_id, booking_ref, refund_status, refunded_pence, cancelled_by",
    )
    .eq("id", bookingId);
  if (businessId) query = query.eq("business_id", businessId);
  const { data } = await query.maybeSingle();
  return (data as BookingCancelRow | null) ?? null;
}

async function freeCancelHours(
  supabase: SupabaseClient,
  businessId: string,
): Promise<number> {
  const { data } = await supabase
    .from("businesses")
    .select("booking_free_cancel_hours")
    .eq("id", businessId)
    .maybeSingle();
  return Number(data?.booking_free_cancel_hours ?? 24);
}

async function markRefundFailed(
  supabase: SupabaseClient,
  booking: BookingCancelRow,
  reason: string,
): Promise<void> {
  await supabase
    .from("bookings")
    .update({
      refund_status: "failed",
      refund_failed_reason: reason.slice(0, 300),
    })
    .eq("id", booking.id);
  console.error("[booking-cancel] refund failed", {
    bookingId: booking.id,
    bookingRef: booking.booking_ref,
    error: reason,
  });
  Sentry.captureMessage("Booking cancellation refund failed", {
    level: "error",
    tags: { event: "booking_cancel_refund_failed" },
    fingerprint: ["booking_cancel_refund_failed"],
    extra: {
      bookingId: booking.id,
      bookingRef: booking.booking_ref,
      error: reason,
    },
  });
}

async function runRefund(params: {
  supabase: SupabaseClient;
  booking: BookingCancelRow;
  refundPence: number;
  stripe: Stripe;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const pi = params.booking.stripe_payment_intent_id;
  if (!pi) return { ok: false, reason: "missing_payment_intent" };
  try {
    const refund = await params.stripe.refunds.create(
      {
        payment_intent: pi,
        amount: params.refundPence,
        reason: "requested_by_customer",
        metadata: {
          booking_id: params.booking.id,
          booking_ref: params.booking.booking_ref,
          purpose: "booking_cancel_refund",
        },
      },
      { idempotencyKey: `booking-cancel-refund:${params.booking.id}` },
    );

    const reversalPence = Math.max(
      0,
      Number(params.booking.seller_transfer_pence ?? 0),
    );
    if (reversalPence > 0) {
      const transferId = await findPaymentIntentTransferId(params.stripe, pi);
      if (!transferId) return { ok: false, reason: "transfer missing" };
      await params.stripe.transfers.createReversal(
        transferId,
        {
          amount: reversalPence,
          description: `Jelillow booking cancel ${params.booking.booking_ref}`,
          metadata: {
            booking_id: params.booking.id,
            booking_ref: params.booking.booking_ref,
            stripe_refund_id: refund.id,
            purpose: "booking_cancel_transfer_reversal",
          },
        },
        { idempotencyKey: `booking-cancel-reversal:${refund.id}` },
      );
    }

    await params.supabase
      .from("bookings")
      .update({
        refunded_pence: params.refundPence,
        refund_status: "done",
        refund_failed_reason: null,
      })
      .eq("id", params.booking.id);
    return { ok: true };
  } catch (caught) {
    return {
      ok: false,
      reason: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

export async function cancelBooking(input: {
  bookingId: string;
  cancelledBy: CancelledBy;
  businessId?: string;
  now?: Date;
  supabase?: SupabaseClient;
  stripe?: Stripe;
  send?: BookingSend;
  skipMessages?: boolean;
}): Promise<CancelBookingResult> {
  const supabase = input.supabase ?? createAdminClient();
  const booking = await loadCancelBooking(
    supabase,
    input.bookingId,
    input.businessId,
  );
  if (!booking) {
    return {
      ok: false,
      action: "missing",
      refundPence: 0,
      refundStatus: "none",
      reason: "not_found",
    };
  }

  const hours = await freeCancelHours(supabase, booking.business_id);
  const decision = refundDecision({
    now: input.now ?? new Date(),
    startsAt: booking.starts_at,
    status: booking.status,
    paidPence: booking.paid_pence,
    freeCancelHours: hours,
    cancelledBy: input.cancelledBy,
  });

  if (!decision.cancellable) {
    return {
      ok: true,
      action: "noop",
      refundPence: booking.refunded_pence,
      refundStatus: booking.refund_status,
      reason: decision.reason,
    };
  }

  const refundDue = decision.refundPence > 0;
  const { data: claimed } = await supabase
    .from("bookings")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: input.cancelledBy,
      hold_expires_at: null,
      refund_status: refundDue ? "pending" : "none",
      refund_failed_reason: null,
    })
    .eq("id", booking.id)
    .in("status", ["pending_payment", "confirmed"])
    .select("id")
    .maybeSingle();

  if (!claimed) {
    const latest = await loadCancelBooking(supabase, booking.id);
    return {
      ok: true,
      action: "already_cancelled",
      refundPence: latest?.refunded_pence ?? 0,
      refundStatus: latest?.refund_status ?? "none",
      reason: "already_cancelled",
    };
  }

  const { syncQuoteAfterBookingCancel } = await import("@/lib/quotes/booking-hooks");
  await syncQuoteAfterBookingCancel(booking.id, supabase);

  if (refundDue) {
    const stripe = input.stripe ?? getStripe();
    const refunded = await runRefund({
      supabase,
      booking,
      refundPence: decision.refundPence,
      stripe,
    });
    if (!refunded.ok) {
      await markRefundFailed(supabase, booking, refunded.reason);
      if (!input.skipMessages) {
        await sendBookingCancelledMessages(booking.id, {
          supabase,
          send: input.send,
          cancelledBy: input.cancelledBy,
          refundPence: decision.refundPence,
        });
      }
      return {
        ok: true,
        action: "cancelled_refund_failed",
        refundPence: decision.refundPence,
        refundStatus: "failed",
        reason: refunded.reason,
      };
    }
  }

  if (!input.skipMessages) {
    await sendBookingCancelledMessages(booking.id, {
      supabase,
      send: input.send,
      cancelledBy: input.cancelledBy,
      refundPence: decision.refundPence,
    });
  }

  return {
    ok: true,
    action: "cancelled",
    refundPence: decision.refundPence,
    refundStatus: refundDue ? "done" : "none",
    reason: decision.reason,
  };
}

export async function retryBookingRefund(input: {
  bookingId: string;
  businessId: string;
  supabase?: SupabaseClient;
  stripe?: Stripe;
}): Promise<CancelBookingResult> {
  const supabase = input.supabase ?? createAdminClient();
  const booking = await loadCancelBooking(
    supabase,
    input.bookingId,
    input.businessId,
  );
  if (!booking) {
    return {
      ok: false,
      action: "missing",
      refundPence: 0,
      refundStatus: "none",
      reason: "not_found",
    };
  }
  if (booking.status !== "cancelled") {
    return {
      ok: false,
      action: "not_cancelled",
      refundPence: 0,
      refundStatus: booking.refund_status,
      reason: "not_cancelled",
    };
  }
  if (booking.refund_status === "done") {
    return {
      ok: true,
      action: "already_refunded",
      refundPence: booking.refunded_pence,
      refundStatus: "done",
      reason: "already_refunded",
    };
  }
  if (booking.refund_status !== "failed" && booking.refund_status !== "pending") {
    return {
      ok: false,
      action: "no_refund_due",
      refundPence: 0,
      refundStatus: booking.refund_status,
      reason: "no_refund_due",
    };
  }

  const hours = await freeCancelHours(supabase, booking.business_id);
  const decision = refundDecision({
    now: new Date(),
    startsAt: booking.starts_at,
    status: "confirmed",
    paidPence: booking.paid_pence,
    freeCancelHours: hours,
    cancelledBy: (booking.cancelled_by as CancelledBy) || "seller",
  });
  if (decision.refundPence <= 0) {
    return {
      ok: false,
      action: "no_refund_due",
      refundPence: 0,
      refundStatus: booking.refund_status,
      reason: decision.reason,
    };
  }

  const stripe = input.stripe ?? getStripe();
  const refunded = await runRefund({
    supabase,
    booking,
    refundPence: decision.refundPence,
    stripe,
  });
  if (!refunded.ok) {
    await markRefundFailed(supabase, booking, refunded.reason);
    return {
      ok: false,
      action: "refund_failed",
      refundPence: decision.refundPence,
      refundStatus: "failed",
      reason: refunded.reason,
    };
  }
  return {
    ok: true,
    action: "refunded",
    refundPence: decision.refundPence,
    refundStatus: "done",
    reason: "retried",
  };
}
