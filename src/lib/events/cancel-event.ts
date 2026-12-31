import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import { sendEventCancelled } from "@/lib/events/messages";
import {
  refundBuyerTicket,
  retryTicketRefund,
} from "@/lib/events/refund-ticket";
import { createAdminClient } from "@/lib/supabase/admin";

const REQUEST_BUDGET_MS = 20_000;
const CRON_LIMIT = 50;

export type CancelEventResult = {
  ok: boolean;
  action: string;
  refunded: number;
  cancelled: number;
  failed: number;
  remaining: number;
  ticketCount: number;
  refundPence: number;
};

/**
 * event_cancelled once per order:
 * After tickets of an order are claimed (valid/checked_in → refunded or
 * cancelled), the order is moved to refunded or cancelled only when every
 * ticket of that order is settled AND refund_status is done or none.
 * The WhatsApp send runs only on that status transition. A retry that finds
 * the order already refunded/cancelled does not send again. No extra column.
 */
export async function cancelSellerEvent(input: {
  eventId: string;
  businessId: string;
  supabase?: SupabaseClient;
  stripe?: Stripe;
  budgetMs?: number;
}): Promise<CancelEventResult> {
  const supabase = input.supabase ?? createAdminClient();
  const { data: event } = await supabase
    .from("events")
    .select("id, status, business_id")
    .eq("id", input.eventId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (!event) {
    return empty("missing");
  }

  if (event.status !== "cancelled") {
    const { data: claimed } = await supabase
      .from("events")
      .update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
      })
      .eq("id", input.eventId)
      .eq("business_id", input.businessId)
      .in("status", ["draft", "published"])
      .select("id")
      .maybeSingle();
    if (!claimed && event.status !== "cancelled") {
      const { data: latest } = await supabase
        .from("events")
        .select("status")
        .eq("id", input.eventId)
        .maybeSingle();
      if (latest?.status !== "cancelled") return empty("not_cancellable");
    }
  }

  await releaseHeldOrders(supabase, input.eventId);
  return settleCancelledEvent({
    eventId: input.eventId,
    businessId: input.businessId,
    supabase,
    stripe: input.stripe,
    budgetMs: input.budgetMs ?? REQUEST_BUDGET_MS,
  });
}

export async function retryEventRefunds(input: {
  eventId: string;
  businessId: string;
  supabase?: SupabaseClient;
  stripe?: Stripe;
  budgetMs?: number;
  limit?: number;
}): Promise<CancelEventResult> {
  const supabase = input.supabase ?? createAdminClient();
  const { data: event } = await supabase
    .from("events")
    .select("id, status")
    .eq("id", input.eventId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (!event) return empty("missing");
  if (event.status === "cancelled") {
    return settleCancelledEvent({
      eventId: input.eventId,
      businessId: input.businessId,
      supabase,
      stripe: input.stripe,
      budgetMs: input.budgetMs ?? REQUEST_BUDGET_MS,
      limit: input.limit,
    });
  }
  return retryFailedPaidRefunds({
    eventId: input.eventId,
    businessId: input.businessId,
    supabase,
    stripe: input.stripe,
    budgetMs: input.budgetMs ?? REQUEST_BUDGET_MS,
  });
}

/** Retry buyer refunds that claimed the ticket but Stripe did not finish. */
async function retryFailedPaidRefunds(input: {
  eventId: string;
  businessId: string;
  supabase: SupabaseClient;
  stripe?: Stripe;
  budgetMs: number;
}): Promise<CancelEventResult> {
  const started = Date.now();
  const { data: tickets } = await input.supabase
    .from("tickets")
    .select("id, price_pence, refunded_pence")
    .eq("event_id", input.eventId)
    .eq("business_id", input.businessId)
    .eq("status", "refunded");
  const pending = (tickets ?? []).filter(
    (row) => Number(row.price_pence) > 0 && Number(row.refunded_pence) <= 0,
  );
  let refunded = 0;
  let failed = 0;
  for (const ticket of pending) {
    if (Date.now() - started > input.budgetMs) break;
    const retry = await retryTicketRefund({
      ticketId: ticket.id as string,
      supabase: input.supabase,
      stripe: input.stripe,
    });
    if (retry.ok) refunded += 1;
    else failed += 1;
  }
  const counts = await cancelPreview(input.supabase, input.eventId);
  return {
    ok: failed === 0,
    action: "retried",
    refunded,
    cancelled: 0,
    failed,
    remaining: Math.max(0, pending.length - refunded),
    ticketCount: counts.ticketCount,
    refundPence: counts.refundPence,
  };
}

export async function runEventCancellationRefunds(
  supabase: SupabaseClient = createAdminClient(),
): Promise<Record<string, unknown>> {
  const { data: events } = await supabase
    .from("events")
    .select("id, business_id")
    .eq("status", "cancelled")
    .order("cancelled_at", { ascending: true })
    .limit(20);

  let processed = 0;
  let failed = 0;
  for (const event of events ?? []) {
    if (processed >= CRON_LIMIT) break;
    const result = await settleCancelledEvent({
      eventId: event.id as string,
      businessId: event.business_id as string,
      supabase,
      budgetMs: 25_000,
      limit: CRON_LIMIT - processed,
    });
    processed += result.refunded + result.cancelled;
    failed += result.failed;
  }
  return { processed, failed, runSummary: `processed=${processed} failed=${failed}` };
}

async function settleCancelledEvent(input: {
  eventId: string;
  businessId: string;
  supabase: SupabaseClient;
  stripe?: Stripe;
  budgetMs: number;
  limit?: number;
}): Promise<CancelEventResult> {
  const started = Date.now();
  const { data: tickets } = await input.supabase
    .from("tickets")
    .select("id, status, price_pence, ticket_order_id, refunded_pence")
    .eq("event_id", input.eventId)
    .eq("business_id", input.businessId)
    .order("created_at", { ascending: true });

  const pending = (tickets ?? []).filter((row) => {
    if (row.status === "valid" || row.status === "checked_in") return true;
    if (row.status === "refunded" && Number(row.refunded_pence) <= 0 && Number(row.price_pence) > 0) {
      return true;
    }
    return false;
  });

  let refunded = 0;
  let cancelled = 0;
  let failed = 0;
  const limit = input.limit ?? pending.length;
  const touchedOrders = new Set<string>();

  for (const ticket of pending.slice(0, limit)) {
    if (Date.now() - started > input.budgetMs) break;
    touchedOrders.add(ticket.ticket_order_id as string);
    if (ticket.status === "refunded") {
      const retry = await retryTicketRefund({
        ticketId: ticket.id as string,
        supabase: input.supabase,
        stripe: input.stripe,
        skipOrderTerminal: true,
      });
      if (retry.ok && retry.action !== "already_refunded") refunded += 1;
      else if (!retry.ok) failed += 1;
      continue;
    }
    const result = await refundBuyerTicket({
      ticketId: ticket.id as string,
      businessId: input.businessId,
      ignoreWindow: true,
      allowCheckedIn: true,
      skipOrderTerminal: true,
      supabase: input.supabase,
      stripe: input.stripe,
    });
    if (result.action === "cancelled") cancelled += 1;
    else if (result.ok && result.refundStatus === "done") refunded += 1;
    else if (result.refundStatus === "failed" || !result.ok) failed += 1;
  }

  for (const orderId of touchedOrders) {
    await maybeNotifyOrderCancelled(input.supabase, orderId);
  }
  // Also notify orders whose tickets were already settled on a previous pass
  // but the order never reached refunded/cancelled because a later retry finished.
  const { data: orders } = await input.supabase
    .from("ticket_orders")
    .select("id")
    .eq("event_id", input.eventId);
  for (const order of orders ?? []) {
    await maybeNotifyOrderCancelled(input.supabase, order.id as string);
  }

  const leftover = pending.length - refunded - cancelled;
  const counts = await cancelPreview(input.supabase, input.eventId);
  return {
    ok: failed === 0,
    action: "cancelled",
    refunded,
    cancelled,
    failed,
    remaining: Math.max(0, leftover),
    ticketCount: counts.ticketCount,
    refundPence: counts.refundPence,
  };
}

async function maybeNotifyOrderCancelled(
  supabase: SupabaseClient,
  orderId: string,
): Promise<void> {
  const { data: order } = await supabase
    .from("ticket_orders")
    .select("id, status, refund_status, total_pence")
    .eq("id", orderId)
    .maybeSingle();
  if (!order) return;
  if (order.status === "refunded" || order.status === "cancelled") return;

  const { data: tickets } = await supabase
    .from("tickets")
    .select("status, price_pence, refunded_pence")
    .eq("ticket_order_id", orderId);
  const open = (tickets ?? []).some(
    (row) =>
      row.status === "valid" ||
      row.status === "checked_in" ||
      row.status === "held",
  );
  if (open) return;
  const unpaidRefund = (tickets ?? []).some(
    (row) =>
      row.status === "refunded" &&
      Number(row.price_pence) > 0 &&
      Number(row.refunded_pence) <= 0,
  );
  if (unpaidRefund || order.refund_status === "failed" || order.refund_status === "pending") {
    return;
  }

  const nextStatus = Number(order.total_pence) <= 0 ? "cancelled" : "refunded";
  const { data: claimed } = await supabase
    .from("ticket_orders")
    .update({
      status: nextStatus,
      refund_status: nextStatus === "refunded" ? "done" : "none",
    })
    .eq("id", orderId)
    .in("status", ["paid", "free", "part_refunded", "held"])
    .select("id")
    .maybeSingle();
  if (!claimed) return;
  try {
    await sendEventCancelled({ ticketOrderId: orderId, supabase });
  } catch (caught) {
    console.error("[event-cancel] notice failed", {
      orderId,
      error: caught instanceof Error ? caught.message : String(caught),
    });
  }
}

async function releaseHeldOrders(
  supabase: SupabaseClient,
  eventId: string,
): Promise<void> {
  const { data: held } = await supabase
    .from("ticket_orders")
    .select("id")
    .eq("event_id", eventId)
    .eq("status", "held");
  for (const order of held ?? []) {
    await supabase
      .from("ticket_orders")
      .update({ status: "expired", hold_expires_at: null })
      .eq("id", order.id)
      .eq("status", "held");
    await supabase
      .from("tickets")
      .update({
        status: "cancelled",
        cancelled_at: new Date().toISOString(),
      })
      .eq("ticket_order_id", order.id)
      .eq("status", "held");
  }
}

export async function cancelPreview(
  supabase: SupabaseClient,
  eventId: string,
): Promise<{ ticketCount: number; refundPence: number }> {
  const { data: tickets } = await supabase
    .from("tickets")
    .select("status, price_pence")
    .eq("event_id", eventId)
    .in("status", ["valid", "checked_in"]);
  const rows = tickets ?? [];
  return {
    ticketCount: rows.length,
    refundPence: rows.reduce((sum, row) => sum + Math.max(0, Number(row.price_pence)), 0),
  };
}

export async function eventRefundFailures(
  supabase: SupabaseClient,
  eventId: string,
): Promise<number> {
  const { count } = await supabase
    .from("ticket_orders")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .eq("refund_status", "failed");
  return count ?? 0;
}

function empty(action: string): CancelEventResult {
  return {
    ok: false,
    action,
    refunded: 0,
    cancelled: 0,
    failed: 0,
    remaining: 0,
    ticketCount: 0,
    refundPence: 0,
  };
}
