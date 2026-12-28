import type { SupabaseClient } from "@supabase/supabase-js";

import {
  isMissingColumnError,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import {
  collectByFrom,
  collectByOrNull,
  extendCollectBy,
} from "@/lib/orders/collect-window";
import { ORDER_STATUS } from "@/lib/orders/status";

const COLLECT_METHOD: DeliveryMethod = "collect";

/** Dashboard: show Ready for collection only for PAID collect orders not yet notified. */
export function canShowReadyForCollectionButton(params: {
  status: string;
  deliveryMethod: string | null | undefined;
  readyForCollectionAt: string | null | undefined;
  columnAvailable: boolean;
}): boolean {
  return (
    params.columnAvailable &&
    params.status === ORDER_STATUS.PAID &&
    params.deliveryMethod === COLLECT_METHOD &&
    !params.readyForCollectionAt
  );
}

/** The single primary collect action for an order, or null when there is none. */
export function collectPrimaryAction(
  params: Parameters<typeof canShowReadyForCollectionButton>[0],
): "ready" | "collect" | null {
  if (
    params.status !== ORDER_STATUS.PAID ||
    params.deliveryMethod !== COLLECT_METHOD
  ) {
    return null;
  }
  return canShowReadyForCollectionButton(params) ? "ready" : "collect";
}

export function collectByIsoForReady(readyAt: string): string {
  return collectByFrom(readyAt).toISOString();
}

/** Seller may extend only a ready collect order that is still paid. */
export function canExtendCollectBy(params: {
  status: string;
  deliveryMethod: string | null | undefined;
  readyForCollectionAt: string | null | undefined;
}): boolean {
  return (
    params.status === ORDER_STATUS.PAID &&
    params.deliveryMethod === COLLECT_METHOD &&
    Boolean(params.readyForCollectionAt?.trim())
  );
}

export type ExtendCollectByOutcome =
  | { action: "extended"; orderId: string; collectBy: string }
  | { action: "not_found"; orderId: string }
  | { action: "not_collect_order"; orderId: string; deliveryMethod: string | null }
  | { action: "not_ready"; orderId: string }
  | { action: "invalid_status"; orderId: string; status: string }
  | { action: "unavailable"; orderId: string };

/**
 * Extend collect_by by 7 days. Does not message the buyer.
 * The order must belong to the seller's shop.
 */
export async function extendOrderCollectBy(
  supabase: SupabaseClient,
  orderId: string,
  businessId: string,
): Promise<ExtendCollectByOutcome> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, business_id, status, delivery_method, ready_for_collection_at, collect_by",
    )
    .eq("id", orderId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    if (
      isMissingColumnError(error.message, "collect_by") ||
      isMissingColumnError(error.message, "ready_for_collection_at")
    ) {
      return { action: "unavailable", orderId };
    }
    throw new Error(error.message);
  }
  if (!order) {
    return { action: "not_found", orderId };
  }

  const deliveryMethod =
    typeof order.delivery_method === "string"
      ? order.delivery_method.trim() || null
      : null;
  const status = String(order.status ?? "");
  const readyAt =
    typeof order.ready_for_collection_at === "string"
      ? order.ready_for_collection_at
      : null;

  if (deliveryMethod !== COLLECT_METHOD) {
    return { action: "not_collect_order", orderId, deliveryMethod };
  }
  if (status !== ORDER_STATUS.PAID) {
    return { action: "invalid_status", orderId, status };
  }
  if (!readyAt) {
    return { action: "not_ready", orderId };
  }

  const next = extendCollectBy(collectByOrNull(order.collect_by)).toISOString();
  const extendUpdate: Record<string, string | null> = {
    collect_by: next,
    collect_reminder_sent_at: null,
    collect_overdue_notified_at: null,
  };
  let { data: updated, error: updateError } = await supabase
    .from("orders")
    .update(extendUpdate)
    .eq("id", orderId)
    .eq("business_id", businessId)
    .eq("status", ORDER_STATUS.PAID)
    .eq("delivery_method", COLLECT_METHOD)
    .not("ready_for_collection_at", "is", null)
    .select("id, collect_by")
    .maybeSingle();

  if (
    updateError &&
    (isMissingColumnError(updateError.message, "collect_reminder_sent_at") ||
      isMissingColumnError(updateError.message, "collect_overdue_notified_at"))
  ) {
    const fallback = await supabase
      .from("orders")
      .update({ collect_by: next })
      .eq("id", orderId)
      .eq("business_id", businessId)
      .eq("status", ORDER_STATUS.PAID)
      .eq("delivery_method", COLLECT_METHOD)
      .not("ready_for_collection_at", "is", null)
      .select("id, collect_by")
      .maybeSingle();
    updated = fallback.data;
    updateError = fallback.error;
  }

  if (updateError) {
    if (isMissingColumnError(updateError.message, "collect_by")) {
      return { action: "unavailable", orderId };
    }
    throw new Error(updateError.message);
  }
  if (!updated) {
    return { action: "not_found", orderId };
  }

  return {
    action: "extended",
    orderId,
    collectBy: collectByOrNull(updated.collect_by) ?? next,
  };
}
