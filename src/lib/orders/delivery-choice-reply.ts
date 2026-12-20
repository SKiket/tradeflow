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
  detectDeliveryChoiceReply,
  detectDeliveryMethodReply,
  formatDeliveryChoiceList,
  formatDeliveryLine,
  isDeliveryFree,
  isMissingColumnError,
  loadOrderPackResult,
  loadOrderSizeClass,
  nextDayOffered,
  offersBothDeliveryOptions,
  offersDeliveryChoice,
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  settingsForPackResult,
  type DeliveryMethod,
  type DeliveryService,
  type ShopDeliverySettings,
} from "@/lib/orders/delivery-options";
import type { SizeClass } from "@/lib/orders/delivery-rates";
import {
  liveServiceEstimate,
  liveStandardEstimate,
  loadDispatchSchedule,
} from "@/lib/orders/delivery-estimate";
import {
  largestParcelSize,
  type PackedParcel,
} from "@/lib/orders/parcel-packing";
import { ORDER_STATUS } from "@/lib/orders/status";
import { notifySellerOfUnclearDeliveryChoice } from "@/lib/support/notify-seller";

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

export async function loadShopDeliverySettings(
  supabase: SupabaseClient,
  businessId: string,
): Promise<ShopDeliverySettings> {
  const withNext = await supabase
    .from("businesses")
    .select(
      "delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence, next_day_enabled",
    )
    .eq("id", businessId)
    .maybeSingle();
  if (
    withNext.error &&
    isMissingColumnError(withNext.error.message, "next_day_enabled")
  ) {
    const retry = await supabase
      .from("businesses")
      .select(
        "delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence",
      )
      .eq("id", businessId)
      .maybeSingle();
    return parseShopDeliverySettings(retry.data ?? {});
  }
  return parseShopDeliverySettings(withNext.data ?? {});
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
  parcels?: PackedParcel[] | null,
  standardEstimate?: { from: string; to: string } | null,
  nextDayEstimate?: { from: string; to: string } | null,
): string {
  if (nextDayOffered(settings)) {
    return t("draft.delivery_choice_ask_again_nextday", lang, {
      options: formatDeliveryChoiceList({
        settings,
        goodsTotalPence,
        sizeClass,
        parcels,
        lang,
        standardEstimate,
        nextDayEstimate,
      }),
    });
  }
  const amountDisplay = isDeliveryFree(settings, goodsTotalPence)
    ? t("draft.delivery_line_free", lang)
    : formatPence(
        deliveryChargePence(settings, goodsTotalPence, sizeClass, parcels),
      );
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
  parcels?: PackedParcel[] | null,
  standardEstimate?: { from: string; to: string } | null,
  nextDayEstimate?: { from: string; to: string } | null,
): boolean {
  if (!lastOutbound) return false;
  const expected = askAgainText(
    settings,
    goodsTotalPence,
    sizeClass,
    lang,
    parcels,
    standardEstimate,
    nextDayEstimate,
  );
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
  service?: DeliveryService;
  sizeClass?: SizeClass;
  parcels?: PackedParcel[] | null;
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
  const packed = await loadOrderPackResult(params.supabase, params.orderId);
  const parcels =
    params.parcels ?? (packed.ok ? packed.parcels : null);
  const settings = settingsForPackResult(params.settings, packed);
  const sizeClass =
    params.sizeClass ??
    (parcels
      ? largestParcelSize(parcels)
      : await loadOrderSizeClass(params.supabase, params.orderId));
  const service: DeliveryService =
    params.method === "delivery" && params.service === "next_day"
      ? "next_day"
      : "standard";
  const fields = orderDeliveryPersistFields({
    settings,
    goodsTotalPence: params.goodsTotalPence,
    sizeClass,
    method: params.method,
    parcels,
    service,
  });

  const choiceUpdate = {
    delivery_method: params.method,
    delivery_fee_pence: fields.delivery_fee_pence,
    delivery_size_class: fields.delivery_size_class,
    delivery_courier_cost_pence: fields.delivery_courier_cost_pence,
    delivery_parcels: fields.delivery_parcels,
    delivery_service: fields.delivery_service,
  };
  let { error: choiceError } = await params.supabase
    .from("orders")
    .update(choiceUpdate)
    .eq("id", params.orderId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION);
  if (
    choiceError &&
    isMissingColumnError(choiceError.message, "delivery_service")
  ) {
    const { delivery_service: _svc, ...withoutService } = choiceUpdate;
    const retry = await params.supabase
      .from("orders")
      .update(withoutService)
      .eq("id", params.orderId)
      .eq("status", ORDER_STATUS.PENDING_CONFIRMATION);
    choiceError = retry.error;
  }
  if (
    choiceError &&
    isMissingColumnError(choiceError.message, "delivery_parcels")
  ) {
    const { delivery_parcels: _ignored, ...withoutParcels } = choiceUpdate;
    const retry = await params.supabase
      .from("orders")
      .update(withoutParcels)
      .eq("id", params.orderId)
      .eq("status", ORDER_STATUS.PENDING_CONFIRMATION);
    if (
      retry.error &&
      isMissingColumnError(retry.error.message, "delivery_service")
    ) {
      const { delivery_service: _svc, ...legacy } = withoutParcels;
      await params.supabase
        .from("orders")
        .update(legacy)
        .eq("id", params.orderId)
        .eq("status", ORDER_STATUS.PENDING_CONFIRMATION);
    }
  }

  const schedule = await loadDispatchSchedule(
    params.supabase,
    params.businessId,
  );
  const deliveryLine =
    formatDeliveryLine({
      settings,
      goodsTotalPence: params.goodsTotalPence,
      method: params.method,
      sizeClass,
      parcels,
      lang,
      service,
      estimate: liveServiceEstimate(schedule, service),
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
  parcels?: PackedParcel[] | null;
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
  const packed = params.orderId
    ? await loadOrderPackResult(params.supabase, params.orderId)
    : { ok: true as const, parcels: [] as PackedParcel[] };
  const parcels =
    params.parcels ??
    (packed.ok && packed.parcels.length ? packed.parcels : null);
  const settings = settingsForPackResult(params.settings, packed);
  const sizeClass =
    params.sizeClass ??
    (parcels
      ? largestParcelSize(parcels)
      : params.orderId
        ? await loadOrderSizeClass(params.supabase, params.orderId)
        : "small");
  const last = await lastOutboundText(params.supabase, params.threadId);
  const schedule = await loadDispatchSchedule(
    params.supabase,
    params.businessId,
  );
  const standardEstimate = liveStandardEstimate(schedule);
  const nextDayEstimate = liveServiceEstimate(schedule, "next_day");

  if (
    wasAskAgain(
      last,
      settings,
      params.goodsTotalPence,
      sizeClass,
      lang,
      parcels,
      standardEstimate,
      nextDayEstimate,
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
    settings,
    params.goodsTotalPence,
    sizeClass,
    lang,
    parcels,
    standardEstimate,
    nextDayEstimate,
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

export {
  detectDeliveryChoiceReply,
  detectDeliveryMethodReply,
  offersBothDeliveryOptions,
  offersDeliveryChoice,
};
