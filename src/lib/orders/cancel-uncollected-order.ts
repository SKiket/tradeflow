/**
 * Seller cancel of a ready collect order after collect_by has passed.
 * Full refund via initiateRefund, then restock. Never a second Stripe path.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { orderHasOpenDispute } from "@/lib/disputes/open-disputes";
import { resolveLang } from "@/lib/i18n";
import { restockCancelledOrder } from "@/lib/orders/cancel-late-order";
import {
  collectionCancelBuyerText,
  isCollectByPassed,
} from "@/lib/orders/collection-reminders";
import { collectByOrNull } from "@/lib/orders/collect-window";
import {
  buyerPaidTotalPence,
  initiateRefund,
  type InitiateRefundOutcome,
} from "@/lib/orders/refund-order";
import { ORDER_STATUS } from "@/lib/orders/status";

export type CancelUncollectedResult =
  | {
      ok: true;
      orderId: string;
      orderRef: string;
      amountPence: number;
    }
  | {
      ok: false;
      reason: "not_found" | "not_cancellable" | "failed";
      error?: string;
    };

export async function cancelUncollectedOrder(
  supabase: SupabaseClient,
  orderId: string,
  businessId: string,
  deps?: { initiateRefund?: typeof initiateRefund; now?: Date },
): Promise<CancelUncollectedResult> {
  const refundFn = deps?.initiateRefund ?? initiateRefund;
  const now = deps?.now ?? new Date();

  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, ready_for_collection_at, collect_by, total_pence, delivery_fee_pence",
    )
    .eq("id", orderId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) return { ok: false, reason: "not_found" };

  const collectBy = collectByOrNull(order.collect_by);
  const readyAt =
    typeof order.ready_for_collection_at === "string"
      ? order.ready_for_collection_at.trim()
      : "";
  const disputeOpen = await orderHasOpenDispute(supabase, {
    businessId,
    orderId,
  });
  if (
    disputeOpen ||
    order.status !== ORDER_STATUS.PAID ||
    order.delivery_method !== "collect" ||
    !readyAt ||
    !collectBy ||
    !isCollectByPassed(collectBy, now)
  ) {
    return { ok: false, reason: "not_cancellable" };
  }

  const amountPence = buyerPaidTotalPence({
    total_pence: Number(order.total_pence) || 0,
    delivery_fee_pence:
      typeof order.delivery_fee_pence === "number" ? order.delivery_fee_pence : 0,
  });

  let refund: InitiateRefundOutcome;
  try {
    refund = await refundFn(supabase, orderId, {
      amountPence,
      reason: "collection_uncollected",
    });
  } catch (caught) {
    return {
      ok: false,
      reason: "failed",
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }
  if (refund.action !== "refund_pending") {
    return { ok: false, reason: "failed", error: refund.action };
  }

  try {
    await restockCancelledOrder(supabase, orderId);
  } catch (caught) {
    return {
      ok: false,
      reason: "failed",
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }

  const { error: statusError } = await supabase
    .from("orders")
    .update({ status: ORDER_STATUS.CANCELLED })
    .eq("id", orderId)
    .eq("business_id", businessId);
  if (statusError) {
    return { ok: false, reason: "failed", error: statusError.message };
  }
  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: businessId,
    from_status: ORDER_STATUS.REFUND_PENDING,
    to_status: ORDER_STATUS.CANCELLED,
  });

  await tellBuyer(supabase, {
    businessId,
    customerId: order.customer_id as string,
    threadId: (order.thread_id as string | null) ?? null,
    orderRef: order.order_ref as string,
  });

  return {
    ok: true,
    orderId,
    orderRef: order.order_ref as string,
    amountPence,
  };
}

async function tellBuyer(
  supabase: SupabaseClient,
  params: {
    businessId: string;
    customerId: string;
    threadId: string | null;
    orderRef: string;
  },
): Promise<void> {
  const { data: customer } = await supabase
    .from("customers")
    .select("id, phone_e164, preferred_language")
    .eq("id", params.customerId)
    .maybeSingle();
  if (!customer?.phone_e164) return;
  const lang = resolveLang(
    typeof customer.preferred_language === "string"
      ? customer.preferred_language
      : null,
  );
  const text = collectionCancelBuyerText({ lang, orderRef: params.orderRef });
  try {
    await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: customer.phone_e164 as string,
      text,
      threadId: params.threadId ?? undefined,
      customerId: customer.id as string,
      supabase,
    });
  } catch (err) {
    console.error("[cancel-uncollected] buyer message failed", {
      orderRef: params.orderRef,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
