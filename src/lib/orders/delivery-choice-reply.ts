/**
 * WhatsApp delivery-choice replies while a PENDING_CONFIRMATION draft is open.
 * Deterministic only — never guesses collect vs delivery.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { t } from "@/lib/i18n";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  deliveryChargePence,
  detectDeliveryMethodReply,
  formatDeliveryLine,
  isDeliveryFree,
  loadOrderSizeClass,
  offersBothDeliveryOptions,
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  type DeliveryMethod,
  type ShopDeliverySettings,
} from "@/lib/orders/delivery-options";
import type { SizeClass } from "@/lib/orders/delivery-rates";
import { ORDER_STATUS } from "@/lib/orders/status";
import { notifySellerOfUnclearDeliveryChoice } from "@/lib/support/notify-seller";

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

export async function loadShopDeliverySettings(
  supabase: SupabaseClient,
  businessId: string,
): Promise<ShopDeliverySettings> {
  const { data } = await supabase
    .from("businesses")
    .select(
      "delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence",
    )
    .eq("id", businessId)
    .maybeSingle();
  return parseShopDeliverySettings(data ?? {});
}

export async function lastOutboundText(
  supabase: SupabaseClient,
  threadId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from("messages")
    .select("normalised_text")
    .eq("thread_id", threadId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const text = data?.normalised_text;
  return typeof text === "string" ? text : null;
}

function askAgainText(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
  sizeClass: SizeClass,
  lang: string,
): string {
  const amountDisplay = isDeliveryFree(settings, goodsTotalPence)
    ? t("draft.delivery_line_free", lang)
    : formatPence(deliveryChargePence(settings, goodsTotalPence, sizeClass));
  return t("draft.delivery_choice_ask_again", lang, {
    amount: amountDisplay,
  });
}

function wasAskAgain(
  lastOutbound: string | null,
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
  sizeClass: SizeClass,
  lang: string,
): boolean {
  if (!lastOutbound) return false;
  const expected = askAgainText(settings, goodsTotalPence, sizeClass, lang);
  return lastOutbound.includes(expected) || lastOutbound === expected;
}

export type DeliveryChoiceReplyOutcome =
  | {
      handled: true;
      action: "choice_recorded" | "choice_ask_again" | "choice_escalated";
      outboundMessageId: string;
      deliveryMethod?: DeliveryMethod;
    }
  | { handled: false };

/** Store a delivery choice on the draft and ack the buyer. */
export async function recordDraftDeliveryChoice(params: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  orderId: string;
  goodsTotalPence: number;
  settings: ShopDeliverySettings;
  method: DeliveryMethod;
  sizeClass?: SizeClass;
}): Promise<{
  handled: true;
  action: "choice_recorded";
  outboundMessageId: string;
  deliveryMethod: DeliveryMethod;
}> {
  const lang = await getCustomerPreferredLanguage(
    params.supabase,
    params.customerId,
  );
  const sizeClass =
    params.sizeClass ??
    (await loadOrderSizeClass(params.supabase, params.orderId));
  const fields = orderDeliveryPersistFields({
    settings: params.settings,
    goodsTotalPence: params.goodsTotalPence,
    sizeClass,
    method: params.method,
  });

  await params.supabase
    .from("orders")
    .update({
      delivery_method: params.method,
      delivery_fee_pence: fields.delivery_fee_pence,
      delivery_size_class: fields.delivery_size_class,
      delivery_courier_cost_pence: fields.delivery_courier_cost_pence,
    })
    .eq("id", params.orderId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION);

  const deliveryLine =
    formatDeliveryLine({
      settings: params.settings,
      goodsTotalPence: params.goodsTotalPence,
      method: params.method,
      sizeClass,
      lang,
    }) ?? params.method;

  const ack = t("draft.delivery_choice_ack", lang, {
    choice: deliveryLine,
    total: formatPence(params.goodsTotalPence + fields.delivery_fee_pence),
  });

  const sent = await sendWhatsAppMessage({
    businessId: params.businessId,
    toPhoneE164: params.customerPhoneE164,
    text: ack,
    threadId: params.threadId,
    customerId: params.customerId,
    supabase: params.supabase,
    audience: "buyer",
    scheduleOutboundRetry: false,
  });

  return {
    handled: true,
    action: "choice_recorded",
    outboundMessageId: sent.messageId,
    deliveryMethod: params.method,
  };
}

/**
 * Re-ask the delivery question once; on a second consecutive unclear reply,
 * escalate to the seller and tell the buyer.
 */
export async function handleUnclearDeliveryChoice(params: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
  orderRef: string;
  goodsTotalPence: number;
  settings: ShopDeliverySettings;
  sizeClass?: SizeClass;
  orderId?: string;
}): Promise<{
  handled: true;
  action: "choice_ask_again" | "choice_escalated";
  outboundMessageId: string;
}> {
  const lang = await getCustomerPreferredLanguage(
    params.supabase,
    params.customerId,
  );
  const sizeClass =
    params.sizeClass ??
    (params.orderId
      ? await loadOrderSizeClass(params.supabase, params.orderId)
      : "small");
  const last = await lastOutboundText(params.supabase, params.threadId);

  if (
    wasAskAgain(
      last,
      params.settings,
      params.goodsTotalPence,
      sizeClass,
      lang,
    )
  ) {
    const buyerMsg = t("draft.delivery_choice_escalate_buyer", lang);
    const sent = await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: params.customerPhoneE164,
      text: buyerMsg,
      threadId: params.threadId,
      customerId: params.customerId,
      supabase: params.supabase,
      audience: "buyer",
      scheduleOutboundRetry: false,
    });
    await notifySellerOfUnclearDeliveryChoice({
      businessId: params.businessId,
      orderRef: params.orderRef,
      customerPhoneE164: params.customerPhoneE164,
      buyerReply: params.messageText,
      supabase: params.supabase,
    }).catch((err) => {
      console.error(
        "[delivery-choice] seller escalate notify failed",
        err instanceof Error ? err.message : String(err),
      );
    });
    return {
      handled: true,
      action: "choice_escalated",
      outboundMessageId: sent.messageId,
    };
  }

  const ask = askAgainText(
    params.settings,
    params.goodsTotalPence,
    sizeClass,
    lang,
  );
  const sent = await sendWhatsAppMessage({
    businessId: params.businessId,
    toPhoneE164: params.customerPhoneE164,
    text: ask,
    threadId: params.threadId,
    customerId: params.customerId,
    supabase: params.supabase,
    audience: "buyer",
    scheduleOutboundRetry: false,
  });
  return {
    handled: true,
    action: "choice_ask_again",
    outboundMessageId: sent.messageId,
  };
}

export { detectDeliveryMethodReply, offersBothDeliveryOptions };
