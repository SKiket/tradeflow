/**
 * Seller confirms the buyer's collection time proposal.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { resolveLang } from "@/lib/i18n";
import { collectConfirmedBuyerText } from "@/lib/orders/collect-time";
import { ORDER_STATUS } from "@/lib/orders/status";

export type ConfirmCollectTimeResult =
  | {
      ok: true;
      orderId: string;
      text: string;
      buyerMessaged: boolean;
    }
  | { ok: false; reason: "not_found" | "not_confirmable" | "failed"; error?: string };

export async function confirmCollectTime(
  supabase: SupabaseClient,
  orderId: string,
  businessId: string,
  now: Date = new Date(),
): Promise<ConfirmCollectTimeResult> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, ready_for_collection_at, collect_proposed_text, collect_confirmed_at",
    )
    .eq("id", orderId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) return { ok: false, reason: "not_found" };

  const proposed =
    typeof order.collect_proposed_text === "string"
      ? order.collect_proposed_text.trim()
      : "";
  const readyAt =
    typeof order.ready_for_collection_at === "string"
      ? order.ready_for_collection_at.trim()
      : "";
  if (
    order.status !== ORDER_STATUS.PAID ||
    order.delivery_method !== "collect" ||
    !readyAt ||
    !proposed ||
    order.collect_confirmed_at
  ) {
    return { ok: false, reason: "not_confirmable" };
  }

  const confirmedAt = now.toISOString();
  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ collect_confirmed_at: confirmedAt })
    .eq("id", orderId)
    .eq("business_id", businessId)
    .eq("status", ORDER_STATUS.PAID)
    .is("collect_confirmed_at", null)
    .select("id")
    .maybeSingle();
  if (updateError) {
    return { ok: false, reason: "failed", error: updateError.message };
  }
  if (!updated) return { ok: false, reason: "not_confirmable" };

  let buyerMessaged = false;
  if (order.customer_id) {
    const { data: customer } = await supabase
      .from("customers")
      .select("id, phone_e164, preferred_language")
      .eq("id", order.customer_id)
      .maybeSingle();
    if (customer?.phone_e164) {
      const lang = resolveLang(
        typeof customer.preferred_language === "string"
          ? customer.preferred_language
          : null,
      );
      try {
        await sendWhatsAppMessage({
          businessId,
          toPhoneE164: customer.phone_e164 as string,
          text: collectConfirmedBuyerText({
            lang,
            orderRef: order.order_ref as string,
            text: proposed,
          }),
          threadId: (order.thread_id as string | null) ?? undefined,
          customerId: customer.id as string,
          supabase,
        });
        buyerMessaged = true;
      } catch (sendError) {
        console.error("[collect-time] buyer confirmation failed", {
          orderId,
          error:
            sendError instanceof Error ? sendError.message : String(sendError),
        });
      }
    }
  }

  return {
    ok: true,
    orderId,
    text: proposed,
    buyerMessaged,
  };
}
