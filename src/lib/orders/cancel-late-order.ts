/**
 * Cancel a late, unshipped paid delivery order for a full refund.
 * Reusable by buyer WhatsApp (34b-3c-1) and later automatic cancel (34b-3c-2).
 *
 * Refund first, then restock. Never restock without a refund.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { orderHasOpenDispute } from "@/lib/disputes/open-disputes";
import {
  claimOrderForLabels,
  releaseOrderLabelClaim,
} from "@/lib/orders/buy-order-labels";
import {
  formatBuyerPaidAmount,
  isCancellableByBuyer,
} from "@/lib/orders/buyer-cancel";
import {
  addLondonWorkingDays,
  londonClock,
} from "@/lib/orders/delivery-estimate";
import {
  buyerPaidTotalPence,
  initiateRefund,
  type InitiateRefundOutcome,
} from "@/lib/orders/refund-order";
import { ORDER_STATUS } from "@/lib/orders/status";
import { notifySellerOfBuyerCancel } from "@/lib/support/notify-seller";

export type CancelLateOrderResult =
  | {
      ok: true;
      orderId: string;
      orderRef: string;
      amountPence: number;
      amountLabel: string;
      labelsAlreadyBought: boolean;
    }
  | { ok: false; reason: "busy" | "not_cancellable" | "failed"; error?: string };

export type CancelLateOrderDeps = {
  initiateRefund?: typeof initiateRefund;
  now?: Date;
  todayYmd?: string;
  reason?: "buyer" | "auto";
};

type OrderRow = {
  id: string;
  order_ref: string;
  business_id: string;
  customer_id: string;
  status: string;
  delivery_method: string | null;
  deleted_at: string | null;
  dispatch_by: string | null;
  total_pence: number;
  delivery_fee_pence: number | null;
  restocked_at: string | null;
  cancelled_late_at: string | null;
  packed_at: string | null;
};

function isMissingColumn(message: string | undefined, column: string): boolean {
  return Boolean(message && new RegExp(column, "i").test(message));
}

async function loadOrder(
  supabase: SupabaseClient,
  orderId: string,
): Promise<OrderRow | null> {
  const { data, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, status, delivery_method, deleted_at, dispatch_by, total_pence, delivery_fee_pence, restocked_at, cancelled_late_at, packed_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as OrderRow | null) ?? null;
}

async function orderStillCancellable(
  supabase: SupabaseClient,
  order: OrderRow,
  todayYmd: string,
  reason: "buyer" | "auto",
): Promise<boolean> {
  const hasOpenDispute = await orderHasOpenDispute(supabase, {
    businessId: order.business_id,
    orderId: order.id,
  });
  if (reason === "auto") {
    const due =
      typeof order.dispatch_by === "string" && order.dispatch_by.trim()
        ? order.dispatch_by.slice(0, 10)
        : null;
    return (
      !hasOpenDispute &&
      order.status === ORDER_STATUS.PAID &&
      order.delivery_method === "delivery" &&
      order.deleted_at == null &&
      !(typeof order.packed_at === "string" && order.packed_at.trim()) &&
      due != null &&
      todayYmd > addLondonWorkingDays(due, 2)
    );
  }
  return isCancellableByBuyer(
    {
      status: order.status,
      delivery_method: order.delivery_method,
      deleted_at: order.deleted_at,
      dispatch_by: order.dispatch_by,
      hasOpenDispute,
    },
    todayYmd,
  );
}

async function labelsAlreadyBought(
  supabase: SupabaseClient,
  orderId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("order_shipments")
    .select("id")
    .eq("order_id", orderId)
    .limit(1);
  if (error) {
    if (/order_shipments/i.test(error.message)) return false;
    throw new Error(error.message);
  }
  return (data ?? []).length > 0;
}

/**
 * Put paid quantities back on sale. Idempotent via orders.restocked_at.
 * Reuses adjust_variant_stock with inventory reason restock_cancellation.
 */
export async function restockCancelledOrder(
  supabase: SupabaseClient,
  orderId: string,
): Promise<{ restocked: boolean; already: boolean }> {
  const nowIso = new Date().toISOString();
  const { data: claimed, error: claimError } = await supabase
    .from("orders")
    .update({ restocked_at: nowIso })
    .eq("id", orderId)
    .is("restocked_at", null)
    .select("id, business_id")
    .maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!claimed?.id) return { restocked: false, already: true };

  try {
    const { data: items, error: itemError } = await supabase
      .from("order_items")
      .select("quantity, product_variant_id")
      .eq("order_id", orderId);
    if (itemError) throw new Error(itemError.message);

    for (const item of items ?? []) {
      const qty = Number(item.quantity) || 0;
      const variantId = item.product_variant_id as string | null;
      if (!variantId || qty <= 0) continue;

      const { data: variant, error: variantError } = await supabase
        .from("product_variants")
        .select("id, stock_quantity, track_inventory")
        .eq("id", variantId)
        .maybeSingle();
      if (variantError) throw new Error(variantError.message);
      if (!variant?.track_inventory) continue;

      const nextStock =
        Math.max(0, Number(variant.stock_quantity) || 0) + qty;
      const { error: rpcError } = await supabase.rpc("adjust_variant_stock", {
        p_variant_id: variantId,
        p_stock_quantity: nextStock,
        p_reason: "restock_cancellation",
        p_order_id: orderId,
      });
      if (rpcError) throw new Error(rpcError.message);
    }
    return { restocked: true, already: false };
  } catch (caught) {
    await supabase
      .from("orders")
      .update({ restocked_at: null })
      .eq("id", orderId)
      .eq("restocked_at", nowIso);
    throw caught;
  }
}

async function alertSeller(params: {
  supabase: SupabaseClient;
  order: OrderRow;
  amountPence: number;
  labelsBought: boolean;
  failed: boolean;
  auto: boolean;
}): Promise<void> {
  const result = await notifySellerOfBuyerCancel({
    businessId: params.order.business_id,
    orderId: params.order.id,
    orderRef: params.order.order_ref,
    amountLabel: formatBuyerPaidAmount(params.amountPence),
    labelsAlreadyBought: params.labelsBought,
    failed: params.failed,
    auto: params.auto,
    supabase: params.supabase,
  });
  if (!result.ok) {
    console.error("[cancel-late-order] seller alert failed", {
      orderId: params.order.id,
      orderRef: params.order.order_ref,
      error: result.error,
    });
  }
}

export async function cancelLateOrder(
  supabase: SupabaseClient,
  orderId: string,
  deps?: CancelLateOrderDeps,
): Promise<CancelLateOrderResult> {
  const todayYmd = deps?.todayYmd ?? londonClock(deps?.now ?? new Date()).ymd;
  const refundFn = deps?.initiateRefund ?? initiateRefund;
  const reason = deps?.reason ?? "buyer";

  let claimed = false;
  try {
    const claim = await claimOrderForLabels(supabase, orderId);
    if (claim === "busy") {
      return { ok: false, reason: "busy" };
    }
    claimed = claim === "claimed";

    const order = await loadOrder(supabase, orderId);
    if (!order) return { ok: false, reason: "not_cancellable" };

    if (order.cancelled_late_at) {
      return { ok: false, reason: "not_cancellable" };
    }

    const cancellable = await orderStillCancellable(
      supabase,
      order,
      todayYmd,
      reason,
    );
    if (!cancellable) {
      return { ok: false, reason: "not_cancellable" };
    }

    const amountPence = buyerPaidTotalPence({
      total_pence: order.total_pence,
      delivery_fee_pence: order.delivery_fee_pence ?? 0,
    });
    const labelsBought = await labelsAlreadyBought(supabase, order.id);

    let refund: InitiateRefundOutcome;
    try {
      refund = await refundFn(supabase, order.id, {
        amountPence,
        reason: "late_order_cancelled",
      });
    } catch (caught) {
      const error = caught instanceof Error ? caught.message : String(caught);
      console.error("[cancel-late-order] refund failed", {
        orderId: order.id,
        error,
      });
      await alertSeller({
        supabase,
        order,
        amountPence,
        labelsBought,
        failed: true,
        auto: reason === "auto",
      });
      return { ok: false, reason: "failed", error };
    }

    if (refund.action !== "refund_pending") {
      const error = refund.action;
      console.error("[cancel-late-order] refund did not start", {
        orderId: order.id,
        action: refund.action,
      });
      await alertSeller({
        supabase,
        order,
        amountPence,
        labelsBought,
        failed: true,
        auto: reason === "auto",
      });
      return { ok: false, reason: "failed", error };
    }

    try {
      await restockCancelledOrder(supabase, order.id);
    } catch (caught) {
      const error = caught instanceof Error ? caught.message : String(caught);
      console.error("[cancel-late-order] restock failed after refund", {
        orderId: order.id,
        error,
      });
      await supabase
        .from("orders")
        .update({ cancelled_late_at: new Date().toISOString() })
        .eq("id", order.id);
      await alertSeller({
        supabase,
        order,
        amountPence,
        labelsBought,
        failed: true,
        auto: reason === "auto",
      });
      return { ok: false, reason: "failed", error };
    }

    const { error: markError } = await supabase
      .from("orders")
      .update({ cancelled_late_at: new Date().toISOString() })
      .eq("id", order.id);
    if (markError && !isMissingColumn(markError.message, "cancelled_late_at")) {
      console.error("[cancel-late-order] could not set cancelled_late_at", {
        orderId: order.id,
        error: markError.message,
      });
    }

    await alertSeller({
      supabase,
      order,
      amountPence,
      labelsBought,
      failed: false,
      auto: reason === "auto",
    });

    return {
      ok: true,
      orderId: order.id,
      orderRef: order.order_ref,
      amountPence,
      amountLabel: formatBuyerPaidAmount(amountPence),
      labelsAlreadyBought: labelsBought,
    };
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : String(caught);
    console.error("[cancel-late-order] failed", { orderId, error });
    try {
      const order = await loadOrder(supabase, orderId);
      if (order && order.status === ORDER_STATUS.PAID) {
        await alertSeller({
          supabase,
          order,
          amountPence: buyerPaidTotalPence({
            total_pence: order.total_pence,
            delivery_fee_pence: order.delivery_fee_pence ?? 0,
          }),
          labelsBought: false,
          failed: true,
          auto: reason === "auto",
        });
      }
    } catch (alertError) {
      console.error("[cancel-late-order] failure alert also failed", {
        orderId,
        error:
          alertError instanceof Error ? alertError.message : String(alertError),
      });
    }
    return { ok: false, reason: "failed", error };
  } finally {
    if (claimed) {
      await releaseOrderLabelClaim(supabase, orderId);
    }
  }
}
