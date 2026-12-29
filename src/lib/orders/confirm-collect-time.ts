/**
 * Seller confirms a collection time, or agrees a place and time when the shop
 * is flexible. Stores the seller's wording as written.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { isInServiceWindow } from "@/lib/channels/service-window";
import { resolveLang } from "@/lib/i18n";
import {
  agreedCollectText,
  collectConfirmedBuyerText,
} from "@/lib/orders/collect-time";
import { isMissingColumnError } from "@/lib/orders/delivery-options";
import { ORDER_STATUS } from "@/lib/orders/status";
import { trackingUrl } from "@/lib/storefront/url";
import { loadTrackingToken } from "@/lib/tracking/token";

export type ConfirmCollectTimeResult =
  | {
      ok: true;
      orderId: string;
      text: string;
      buyerMessaged: boolean;
      buyerMissedClosedWindow: boolean;
    }
  | {
      ok: false;
      reason: "not_found" | "not_confirmable" | "invalid_text" | "failed";
      error?: string;
    };

export async function confirmCollectTime(
  supabase: SupabaseClient,
  orderId: string,
  businessId: string,
  nowOrOptions:
    | Date
    | { now?: Date; text?: string | null } = new Date(),
): Promise<ConfirmCollectTimeResult> {
  const options =
    nowOrOptions instanceof Date ? { now: nowOrOptions } : nowOrOptions;
  const now = options.now ?? new Date();

  let orderQuery = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, ready_for_collection_at, collect_proposed_text, collect_confirmed_at, collect_agreed_text",
    )
    .eq("id", orderId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();
  if (
    orderQuery.error &&
    isMissingColumnError(orderQuery.error.message, "collect_agreed_text")
  ) {
    orderQuery = await supabase
      .from("orders")
      .select(
        "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, ready_for_collection_at, collect_proposed_text, collect_confirmed_at",
      )
      .eq("id", orderId)
      .eq("business_id", businessId)
      .is("deleted_at", null)
      .maybeSingle();
  }
  if (orderQuery.error) throw new Error(orderQuery.error.message);
  const order = orderQuery.data;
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
    order.collect_confirmed_at
  ) {
    return { ok: false, reason: "not_confirmable" };
  }

  const sellerInitiated = !proposed;
  if (sellerInitiated) {
    const flexibleLookup = await supabase
      .from("businesses")
      .select("collect_flexible")
      .eq("id", businessId)
      .maybeSingle();
    if (flexibleLookup.error) {
      if (isMissingColumnError(flexibleLookup.error.message, "collect_flexible")) {
        return { ok: false, reason: "not_confirmable" };
      }
      throw new Error(flexibleLookup.error.message);
    }
    if (flexibleLookup.data?.collect_flexible !== true) {
      return { ok: false, reason: "not_confirmable" };
    }
  }

  const raw =
    typeof options.text === "string" ? options.text : sellerInitiated ? "" : proposed;
  const agreed = agreedCollectText(raw);
  if (!agreed) return { ok: false, reason: "invalid_text" };

  const confirmedAt = now.toISOString();
  const updatePayload: Record<string, string> = {
    collect_confirmed_at: confirmedAt,
    collect_agreed_text: agreed,
  };
  let update = await supabase
    .from("orders")
    .update(updatePayload)
    .eq("id", orderId)
    .eq("business_id", businessId)
    .eq("status", ORDER_STATUS.PAID)
    .is("collect_confirmed_at", null)
    .select("id")
    .maybeSingle();
  if (
    update.error &&
    isMissingColumnError(update.error.message, "collect_agreed_text")
  ) {
    update = await supabase
      .from("orders")
      .update({ collect_confirmed_at: confirmedAt })
      .eq("id", orderId)
      .eq("business_id", businessId)
      .eq("status", ORDER_STATUS.PAID)
      .is("collect_confirmed_at", null)
      .select("id")
      .maybeSingle();
  }
  if (update.error) {
    return { ok: false, reason: "failed", error: update.error.message };
  }
  if (!update.data) return { ok: false, reason: "not_confirmable" };

  let buyerMessaged = false;
  let buyerMissedClosedWindow = false;
  if (order.customer_id) {
    const { data: customer } = await supabase
      .from("customers")
      .select("id, phone_e164, preferred_language, last_customer_message_at")
      .eq("id", order.customer_id)
      .maybeSingle();
    if (customer?.phone_e164) {
      const lang = resolveLang(
        typeof customer.preferred_language === "string"
          ? customer.preferred_language
          : null,
      );
      const inWindow = isInServiceWindow({
        last_customer_message_at:
          typeof customer.last_customer_message_at === "string"
            ? customer.last_customer_message_at
            : null,
      });
      if (sellerInitiated && !inWindow) {
        buyerMissedClosedWindow = true;
        console.error("[collect-time] buyer confirmation skipped; window closed", {
          orderId,
        });
      } else {
        try {
          await sendWhatsAppMessage({
            businessId,
            toPhoneE164: customer.phone_e164 as string,
            text: collectConfirmedBuyerText({
              lang,
              orderRef: order.order_ref as string,
              text: agreed,
              url: trackingUrl(
                order.order_ref as string,
                await loadTrackingToken(supabase, orderId),
              ),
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
  }

  return {
    ok: true,
    orderId,
    text: agreed,
    buyerMessaged,
    buyerMissedClosedWindow,
  };
}
