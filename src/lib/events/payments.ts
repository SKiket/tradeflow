import type { SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";

import {
  sendTicketConfirmation,
  sendTicketLateRefund,
} from "@/lib/events/messages";
import { findPaymentIntentTransferId } from "@/lib/orders/refund-order";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export type TicketPaymentResult = {
  handled: boolean;
  ticketOrderId: string | null;
  action: string;
};

function ticketOrderIdFromSession(
  session: Stripe.Checkout.Session,
): string | null {
  const id = session.metadata?.ticket_order_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function sessionHasTicketOrderId(
  session: Stripe.Checkout.Session,
): boolean {
  return ticketOrderIdFromSession(session) != null;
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

async function loadOrder(supabase: SupabaseClient, orderId: string) {
  const { data } = await supabase
    .from("ticket_orders")
    .select(
      "id, business_id, event_id, ref, status, total_pence, platform_fee_pence, hold_expires_at, stripe_payment_intent_id, refunded_pence, refund_status",
    )
    .eq("id", orderId)
    .maybeSingle();
  return data;
}

function sellerTransferPence(order: {
  total_pence: number;
  platform_fee_pence: number;
}): number {
  return Math.max(
    0,
    Number(order.total_pence) - Number(order.platform_fee_pence ?? 0),
  );
}

async function confirmPaid(
  supabase: SupabaseClient,
  orderId: string,
  session: Stripe.Checkout.Session,
): Promise<TicketPaymentResult> {
  const pi = paymentIntentId(session);
  const { data: updated, error } = await supabase
    .from("ticket_orders")
    .update({
      status: "paid",
      paid_at: new Date().toISOString(),
      stripe_payment_intent_id: pi,
      hold_expires_at: null,
    })
    .eq("id", orderId)
    .eq("status", "held")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("[ticket-payment] confirm failed", {
      orderId,
      error: error.message,
    });
    return { handled: false, ticketOrderId: orderId, action: "confirm_error" };
  }
  if (updated) {
    await supabase
      .from("tickets")
      .update({ status: "valid" })
      .eq("ticket_order_id", orderId)
      .eq("status", "held");
    try {
      await sendTicketConfirmation(orderId, { supabase });
    } catch (caught) {
      console.error("[ticket-payment] confirmation send failed", {
        orderId,
        error: caught instanceof Error ? caught.message : String(caught),
      });
    }
    return { handled: true, ticketOrderId: orderId, action: "confirmed" };
  }

  const current = await loadOrder(supabase, orderId);
  if (current?.status === "paid" || current?.status === "free") {
    return { handled: true, ticketOrderId: orderId, action: "already_confirmed" };
  }
  return { handled: true, ticketOrderId: orderId, action: "not_held" };
}

async function refundLatePayment(params: {
  supabase: SupabaseClient;
  order: NonNullable<Awaited<ReturnType<typeof loadOrder>>>;
  session: Stripe.Checkout.Session;
}): Promise<void> {
  const pi =
    paymentIntentId(params.session) ??
    (params.order.stripe_payment_intent_id as string | null);
  if (!pi) {
    console.error("[ticket-payment] late refund missing payment intent", {
      orderId: params.order.id,
    });
    return;
  }
  const stripe = getStripe();
  const amount = Math.max(0, Math.trunc(Number(params.session.amount_total ?? 0)));
  const refund = await stripe.refunds.create(
    {
      payment_intent: pi,
      amount: amount > 0 ? amount : undefined,
      reason: "requested_by_customer",
      metadata: {
        ticket_order_id: params.order.id as string,
        ticket_order_ref: params.order.ref as string,
        purpose: "ticket_late_unavailable",
      },
    },
    { idempotencyKey: `ticket-late-refund:${params.order.id}` },
  );

  const reversalPence = sellerTransferPence({
    total_pence: Number(params.order.total_pence),
    platform_fee_pence: Number(params.order.platform_fee_pence ?? 0),
  });
  if (reversalPence > 0) {
    try {
      const transferId = await findPaymentIntentTransferId(stripe, pi);
      if (transferId) {
        await stripe.transfers.createReversal(
          transferId,
          {
            amount: reversalPence,
            description: `Jelillow ticket late refund ${params.order.ref}`,
            metadata: {
              ticket_order_id: params.order.id as string,
              stripe_refund_id: refund.id,
              purpose: "ticket_late_transfer_reversal",
            },
          },
          { idempotencyKey: `ticket-late-reversal:${refund.id}` },
        );
      }
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : String(caught);
      console.error("[ticket-payment] late refund transfer reversal FAILED", {
        orderId: params.order.id,
        error: reason,
      });
      Sentry.captureMessage("Ticket late refund transfer reversal failed", {
        level: "warning",
        tags: { event: "ticket_late_transfer_reversal" },
        extra: { orderId: params.order.id, error: reason },
      });
    }
  }
}

async function handleLatePaid(
  supabase: SupabaseClient,
  order: NonNullable<Awaited<ReturnType<typeof loadOrder>>>,
  session: Stripe.Checkout.Session,
): Promise<TicketPaymentResult> {
  if (order.status === "paid") {
    return { handled: true, ticketOrderId: order.id as string, action: "already_confirmed" };
  }
  if (
    order.refund_status === "done" &&
    (order.status === "refunded" || order.status === "cancelled")
  ) {
    return { handled: true, ticketOrderId: order.id as string, action: "already_refunded" };
  }

  await refundLatePayment({ supabase, order, session });
  const amount = Math.max(0, Math.trunc(Number(session.amount_total ?? 0)));
  const pi = paymentIntentId(session);
  await supabase
    .from("ticket_orders")
    .update({
      status: "refunded",
      paid_at: new Date().toISOString(),
      stripe_payment_intent_id: pi,
      hold_expires_at: null,
      refunded_pence: amount,
      refund_status: "done",
    })
    .eq("id", order.id);
  await supabase
    .from("tickets")
    .update({
      status: "refunded",
      refunded_pence: 0,
    })
    .eq("ticket_order_id", order.id)
    .in("status", ["held", "cancelled", "valid"]);

  try {
    await sendTicketLateRefund({ ticketOrderId: order.id as string, supabase });
  } catch (caught) {
    console.error("[ticket-payment] late refund message failed", {
      orderId: order.id,
      error: caught instanceof Error ? caught.message : String(caught),
    });
  }
  return { handled: true, ticketOrderId: order.id as string, action: "auto_refunded" };
}

export async function handleTicketCheckoutPaid(
  session: Stripe.Checkout.Session,
): Promise<TicketPaymentResult> {
  const orderId = ticketOrderIdFromSession(session);
  if (!orderId) {
    return { handled: false, ticketOrderId: null, action: "no_ticket_order_id" };
  }
  const supabase = createAdminClient();
  const order = await loadOrder(supabase, orderId);
  if (!order) {
    return { handled: true, ticketOrderId: orderId, action: "missing_order" };
  }
  if (session.payment_status && session.payment_status !== "paid") {
    return { handled: true, ticketOrderId: orderId, action: "not_paid_yet" };
  }
  if (order.status === "paid") {
    return { handled: true, ticketOrderId: orderId, action: "already_confirmed" };
  }

  const holdLive =
    order.status === "held" &&
    order.hold_expires_at &&
    Date.parse(order.hold_expires_at as string) > Date.now();
  if (holdLive) {
    const { data: event } = await supabase
      .from("events")
      .select("status, starts_at")
      .eq("id", order.event_id)
      .maybeSingle();
    const eventOpen =
      event?.status === "published" &&
      Date.parse(event.starts_at as string) > Date.now();
    if (eventOpen) return confirmPaid(supabase, orderId, session);
  }
  return handleLatePaid(supabase, order, session);
}

export async function handleTicketCheckoutFailed(
  session: Stripe.Checkout.Session,
): Promise<TicketPaymentResult> {
  const orderId = ticketOrderIdFromSession(session);
  if (!orderId) {
    return { handled: false, ticketOrderId: null, action: "no_ticket_order_id" };
  }
  const supabase = createAdminClient();
  const { data } = await supabase
    .from("ticket_orders")
    .update({ status: "expired", hold_expires_at: null })
    .eq("id", orderId)
    .eq("status", "held")
    .select("id")
    .maybeSingle();
  if (data) {
    await supabase
      .from("tickets")
      .update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
      })
      .eq("ticket_order_id", orderId)
      .eq("status", "held");
  }
  return {
    handled: true,
    ticketOrderId: orderId,
    action: data ? "expired" : "already_closed",
  };
}
