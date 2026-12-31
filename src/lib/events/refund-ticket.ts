import type { SupabaseClient } from "@supabase/supabase-js";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";

import { refundWindow } from "@/lib/events/refund-window";
import { findPaymentIntentTransferId } from "@/lib/orders/refund-order";
import { refundSellerReversalPence } from "@/lib/orders/seller-payout";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export type TicketRefundResult = {
  ok: boolean;
  action: string;
  refundPence: number;
  refundStatus: string;
  reason: string;
};

type TicketRefundRow = {
  id: string;
  business_id: string;
  event_id: string;
  ticket_order_id: string;
  status: string;
  transfer_count: number;
  price_pence: number;
  refunded_pence: number;
  ref: string;
};

/**
 * Buyer refund / free cancel of one ticket.
 *
 * Capacity and double-refund safety:
 * 1. Claim first with a conditional status update (valid → refunded for paid,
 *    valid → cancelled for free). After that the seat is free and a second
 *    click cannot claim the same ticket.
 * 2. Stripe refund uses tickets.price_pence (the snapshot), never the live
 *    ticket_types price. Idempotency key ticket-refund:<ticketId>.
 * 3. Seller transfer reversal uses ticket-reversal:<refundId>, matching share
 *    of (total_pence − platform_fee_pence). Same as 59d: the buyer is refunded
 *    the full ticket price, so the platform fee share is not kept.
 * 4. If Stripe fails, the ticket stays refunded and the order refund_status
 *    is failed. Capacity is not restored (the buyer already lost the seat)
 *    and a retry only repeats the Stripe call. The ticket is not moved back
 *    to valid, so it cannot be sold twice or refunded twice.
 */
export async function refundBuyerTicket(input: {
  ticketId: string;
  businessId?: string;
  now?: Date;
  ignoreWindow?: boolean;
  allowCheckedIn?: boolean;
  /** Event cancel leaves the order open until event_cancelled is sent once. */
  skipOrderTerminal?: boolean;
  supabase?: SupabaseClient;
  stripe?: Stripe;
}): Promise<TicketRefundResult> {
  const supabase = input.supabase ?? createAdminClient();
  const { data: ticket } = await supabase
    .from("tickets")
    .select(
      "id, business_id, event_id, ticket_order_id, status, transfer_count, price_pence, refunded_pence, ref",
    )
    .eq("id", input.ticketId)
    .maybeSingle();
  const row = ticket as TicketRefundRow | null;
  if (!row || (input.businessId && row.business_id !== input.businessId)) {
    return fail("missing", "not_found");
  }

  if (row.status === "refunded" || row.status === "cancelled") {
    const { data: order } = await supabase
      .from("ticket_orders")
      .select("refund_status, refunded_pence")
      .eq("id", row.ticket_order_id)
      .maybeSingle();
    if (order?.refund_status === "failed" || order?.refund_status === "pending") {
      return retryTicketRefund({
        ticketId: row.id,
        supabase,
        stripe: input.stripe,
      });
    }
    return {
      ok: true,
      action: "already_refunded",
      refundPence: Number(row.refunded_pence),
      refundStatus: (order?.refund_status as string) ?? "none",
      reason: "already_refunded",
    };
  }

  const allowedStatus =
    row.status === "valid" ||
    (input.allowCheckedIn && row.status === "checked_in");
  if (!allowedStatus) return fail("not_refundable", "not_valid");

  if (!input.ignoreWindow && Number(row.transfer_count) > 0) {
    return fail("transferred", "transferred");
  }

  const { data: order } = await supabase
    .from("ticket_orders")
    .select(
      "id, status, total_pence, platform_fee_pence, stripe_payment_intent_id, refunded_pence, refund_status, ref",
    )
    .eq("id", row.ticket_order_id)
    .maybeSingle();
  if (!order) return fail("missing", "not_found");

  const { data: event } = await supabase
    .from("events")
    .select("starts_at, status")
    .eq("id", row.event_id)
    .maybeSingle();
  const { data: shop } = await supabase
    .from("businesses")
    .select("event_refund_cutoff_hours")
    .eq("id", row.business_id)
    .maybeSingle();

  const price = Math.max(0, Number(row.price_pence));
  const paidOrder = order.status === "paid" || order.status === "part_refunded";
  const freeOrder = order.status === "free";
  if (!input.ignoreWindow) {
    if (!event || event.status === "cancelled") {
      return fail("event_closed", "event_closed");
    }
    const window = refundWindow(
      event.starts_at as string,
      Number(shop?.event_refund_cutoff_hours ?? 48),
      input.now ?? new Date(),
    );
    if (!window.refundable) return fail("window_closed", "window_closed");
  }

  if (freeOrder || price <= 0) {
    const { data: claimed } = await supabase
      .from("tickets")
      .update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
      })
      .eq("id", row.id)
      .eq("status", row.status)
      .select("id")
      .maybeSingle();
    if (!claimed) {
      return {
        ok: true,
        action: "already_refunded",
        refundPence: 0,
        refundStatus: "none",
        reason: "already_refunded",
      };
    }
    await refreshOrderAfterTicket(
      supabase,
      row.ticket_order_id,
      0,
      true,
      input.skipOrderTerminal,
    );
    return {
      ok: true,
      action: "cancelled",
      refundPence: 0,
      refundStatus: "none",
      reason: "free_cancel",
    };
  }

  if (!paidOrder) return fail("not_refundable", "unpaid");

  const { data: claimed } = await supabase
    .from("tickets")
    .update({ status: "refunded" })
    .eq("id", row.id)
    .eq("status", row.status)
    .select("id")
    .maybeSingle();
  if (!claimed) {
    return retryTicketRefund({
      ticketId: row.id,
      supabase,
      stripe: input.stripe,
      skipOrderTerminal: input.skipOrderTerminal,
    });
  }

  await supabase
    .from("ticket_orders")
    .update({ refund_status: "pending", refund_failed_reason: null })
    .eq("id", order.id);

  const stripe = input.stripe ?? getStripe();
  const paid = await runTicketRefund({
    supabase,
    stripe,
    ticket: row,
    order: {
      id: order.id as string,
      ref: order.ref as string,
      total_pence: Number(order.total_pence),
      platform_fee_pence: Number(order.platform_fee_pence ?? 0),
      stripe_payment_intent_id:
        (order.stripe_payment_intent_id as string | null) ?? null,
      refunded_pence: Number(order.refunded_pence ?? 0),
    },
    refundPence: price,
    skipOrderTerminal: input.skipOrderTerminal,
  });
  if (!paid.ok) {
    await markOrderRefundFailed(supabase, order.id as string, paid.reason);
    return {
      ok: false,
      action: "refund_failed",
      refundPence: price,
      refundStatus: "failed",
      reason: paid.reason,
    };
  }
  return {
    ok: true,
    action: "refunded",
    refundPence: price,
    refundStatus: "done",
    reason: "refunded",
  };
}

export async function retryTicketRefund(input: {
  ticketId: string;
  supabase?: SupabaseClient;
  stripe?: Stripe;
  skipOrderTerminal?: boolean;
}): Promise<TicketRefundResult> {
  const supabase = input.supabase ?? createAdminClient();
  const { data: ticket } = await supabase
    .from("tickets")
    .select(
      "id, business_id, event_id, ticket_order_id, status, transfer_count, price_pence, refunded_pence, ref",
    )
    .eq("id", input.ticketId)
    .maybeSingle();
  if (!ticket) return fail("missing", "not_found");
  if (ticket.status !== "refunded") {
    return fail("not_refundable", "not_refunded");
  }
  if (Number(ticket.refunded_pence) > 0) {
    return {
      ok: true,
      action: "already_refunded",
      refundPence: Number(ticket.refunded_pence),
      refundStatus: "done",
      reason: "already_refunded",
    };
  }
  const { data: order } = await supabase
    .from("ticket_orders")
    .select(
      "id, ref, total_pence, platform_fee_pence, stripe_payment_intent_id, refunded_pence, refund_status",
    )
    .eq("id", ticket.ticket_order_id)
    .maybeSingle();
  if (!order) return fail("missing", "not_found");

  const stripe = input.stripe ?? getStripe();
  const paid = await runTicketRefund({
    supabase,
    stripe,
    ticket: ticket as TicketRefundRow,
    order: {
      id: order.id as string,
      ref: order.ref as string,
      total_pence: Number(order.total_pence),
      platform_fee_pence: Number(order.platform_fee_pence ?? 0),
      stripe_payment_intent_id:
        (order.stripe_payment_intent_id as string | null) ?? null,
      refunded_pence: Number(order.refunded_pence ?? 0),
    },
    refundPence: Math.max(0, Number(ticket.price_pence)),
    skipOrderTerminal: input.skipOrderTerminal,
  });
  if (!paid.ok) {
    await markOrderRefundFailed(supabase, order.id as string, paid.reason);
    return {
      ok: false,
      action: "refund_failed",
      refundPence: Number(ticket.price_pence),
      refundStatus: "failed",
      reason: paid.reason,
    };
  }
  return {
    ok: true,
    action: "refunded",
    refundPence: Number(ticket.price_pence),
    refundStatus: "done",
    reason: "retried",
  };
}

async function runTicketRefund(params: {
  supabase: SupabaseClient;
  stripe: Stripe;
  ticket: TicketRefundRow;
  order: {
    id: string;
    ref: string;
    total_pence: number;
    platform_fee_pence: number;
    stripe_payment_intent_id: string | null;
    refunded_pence: number;
  };
    refundPence: number;
    skipOrderTerminal?: boolean;
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
  const pi = params.order.stripe_payment_intent_id;
  if (!pi) return { ok: false, reason: "missing_payment_intent" };
  try {
    const refund = await params.stripe.refunds.create(
      {
        payment_intent: pi,
        amount: params.refundPence,
        reason: "requested_by_customer",
        metadata: {
          ticket_id: params.ticket.id,
          ticket_order_id: params.order.id,
          purpose: "ticket_refund",
        },
      },
      { idempotencyKey: `ticket-refund:${params.ticket.id}` },
    );

    const sellerTransfer = Math.max(
      0,
      params.order.total_pence - params.order.platform_fee_pence,
    );
    const reversalPence = refundSellerReversalPence({
      refundAmountPence: params.refundPence,
      goodsTotalPence: params.order.total_pence,
      sellerTransferPence: sellerTransfer,
      alreadyRefundedPence: params.order.refunded_pence,
    });
    if (reversalPence > 0) {
      const transferId = await findPaymentIntentTransferId(params.stripe, pi);
      if (!transferId) return { ok: false, reason: "transfer missing" };
      await params.stripe.transfers.createReversal(
        transferId,
        {
          amount: reversalPence,
          description: `Jelillow ticket refund ${params.ticket.ref}`,
          metadata: {
            ticket_id: params.ticket.id,
            ticket_order_id: params.order.id,
            stripe_refund_id: refund.id,
            purpose: "ticket_transfer_reversal",
          },
        },
        { idempotencyKey: `ticket-reversal:${refund.id}` },
      );
    }

    await params.supabase
      .from("tickets")
      .update({ refunded_pence: params.refundPence })
      .eq("id", params.ticket.id);
    await refreshOrderAfterTicket(
      params.supabase,
      params.order.id,
      params.refundPence,
      false,
      params.skipOrderTerminal,
    );
    return { ok: true };
  } catch (caught) {
    return {
      ok: false,
      reason: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

async function refreshOrderAfterTicket(
  supabase: SupabaseClient,
  orderId: string,
  addedRefundPence: number,
  freeCancel: boolean,
  skipOrderTerminal = false,
): Promise<void> {
  const { data: order } = await supabase
    .from("ticket_orders")
    .select("refunded_pence, status")
    .eq("id", orderId)
    .maybeSingle();
  const { data: tickets } = await supabase
    .from("tickets")
    .select("status")
    .eq("ticket_order_id", orderId);
  const remaining = (tickets ?? []).filter(
    (row) => row.status === "valid" || row.status === "checked_in" || row.status === "held",
  ).length;
  const nextRefunded =
    Math.max(0, Number(order?.refunded_pence ?? 0)) + Math.max(0, addedRefundPence);
  const patch: Record<string, unknown> = {
    refunded_pence: nextRefunded,
  };
  if (remaining === 0 && !skipOrderTerminal) {
    patch.status = freeCancel || order?.status === "free" ? "cancelled" : "refunded";
    patch.refund_status = freeCancel ? "none" : "done";
    patch.refund_failed_reason = null;
  } else if (remaining === 0 && skipOrderTerminal) {
    patch.refund_status = freeCancel ? "none" : "done";
    patch.refund_failed_reason = null;
  } else if (!freeCancel) {
    patch.status = "part_refunded";
    patch.refund_status = "done";
    patch.refund_failed_reason = null;
  }
  await supabase.from("ticket_orders").update(patch).eq("id", orderId);
}

async function markOrderRefundFailed(
  supabase: SupabaseClient,
  orderId: string,
  reason: string,
): Promise<void> {
  await supabase
    .from("ticket_orders")
    .update({
      refund_status: "failed",
      refund_failed_reason: reason.slice(0, 300),
    })
    .eq("id", orderId);
  console.error("[ticket-refund] refund failed", { orderId, error: reason });
  Sentry.captureMessage("Ticket refund failed", {
    level: "error",
    tags: { event: "ticket_refund_failed" },
    fingerprint: ["ticket_refund_failed"],
    extra: { orderId, error: reason },
  });
}

function fail(action: string, reason: string): TicketRefundResult {
  return {
    ok: false,
    action,
    refundPence: 0,
    refundStatus: "none",
    reason,
  };
}
