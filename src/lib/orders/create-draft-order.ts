import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { OrderParseItem, OrderParseResult } from "@/lib/ai/tasks/order-parse";
import { enqueuePendingReplay } from "@/lib/channels/pending-replay";
import { buildDraftItemSignature } from "@/lib/channels/send/delivery";
import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { withReplyPrefix } from "@/lib/channels/voice-note";
import { t } from "@/lib/i18n";
import { touchCustomerLastActivity } from "@/lib/customers/last-activity";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  cancelAwaitingPaymentOrder,
  findAwaitingPaymentForThread,
} from "@/lib/orders/confirm-draft-order";
import {
  deliveryChargePence,
  feeForDeliveryMethod,
  formatDeliveryChoiceList,
  formatDeliveryLine,
  freeDeliveryGapPence,
  isDeliveryFree,
  nextDayOffered,
  offersDeliveryChoice,
  offersNoDeliveryOptions,
  isMissingColumnError,
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  settingsForPackResult,
  type DeliveryMethod,
  type DeliveryService,
  type ShopDeliverySettings,
} from "@/lib/orders/delivery-options";
import {
  orderSizeClass,
  parseSizeClass,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import {
  largestParcelSize,
  packParcels,
  type PackedParcel,
} from "@/lib/orders/parcel-packing";
import { productFitsDelivery } from "@/lib/shipping/size-from-measurements";
import {
  defaultDispatchSchedule,
  liveServiceEstimate,
  liveStandardEstimate,
  loadDispatchSchedule,
  type DeliveryEstimate,
} from "@/lib/orders/delivery-estimate";
import { notifySellerOfUnclearDeliveryChoice } from "@/lib/support/notify-seller";
import { ORDER_STATUS } from "@/lib/orders/status";
import { canAcceptOrders } from "@/lib/stripe/billing-gate";
import {
  applyShopLinkToReply,
  parseShopLinkMode,
  resolveShopLinkShare,
} from "@/lib/support/shop-link-share";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildLastTimePrefix,
  draftWeekdayName,
  isDraftStale,
  markDraftLastTimeShown,
} from "@/lib/orders/draft-lifecycle";

/**
 * Minimum per-item match_confidence (and overall gate) required before we
 * create/update a PENDING_CONFIRMATION draft. Anything short falls through
 * to clarification — better to ask than to guess.
 */
export const CONFIRM_THRESHOLD = 0.7;

export type DraftOrderOutcome =
  | {
      action: "ignored";
      reason: "not_order_intent" | "empty_items" | "shop_unavailable";
    }
  | {
      action: "clarification_sent";
      message: string;
      outboundMessageId: string;
    }
  | {
      action: "stock_shortage";
      message: string;
      outboundMessageId: string;
      shortages: StockShortage[];
    }
  | {
      action: "draft_created" | "draft_updated";
      orderId: string;
      orderRef: string;
      totalPence: number;
      outboundMessageId: string;
      confirmationMessage: string;
      /** Present when Twilio (or persist) rejected the confirmation send. */
      sendError?: string;
      /** Set when an unpaid AWAITING_PAYMENT order was cancelled to make room. */
      supersededOrderId?: string;
    };

export interface CreateDraftOrderParams {
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  parseResult: OrderParseResult;
  /** Optional transparency prefix (e.g. voice-note "I heard: … — "). */
  buyerReplyPrefix?: string | null;
  supabase?: SupabaseClient;
  /** Inbound message that produced this draft — used to queue replay. */
  inboundMessageId?: string | null;
  /** When true, caller owns the pending_replay row (replay cron). */
  skipReplayEnqueue?: boolean;
}

interface StockShortage {
  productName: string;
  variantLabel: string | null;
  requested: number;
  available: number;
}

interface ResolvedLine {
  productId: string;
  variantId: string;
  productName: string;
  variantLabel: string | null;
  quantity: number;
  unitPricePence: number;
  costPenceSnapshot: number | null;
  matchConfidence: number;
  trackInventory: boolean;
  available: number;
  sizeClass: SizeClass;
  weightGrams: number | null;
  fitsDelivery: boolean;
}

/**
 * Turn a stored order_parse result into either a PENDING_CONFIRMATION draft
 * (with a confirmation WhatsApp) or a clarification/stock message — never a
 * confirmed order or payment. An existing PENDING_CONFIRMATION on the thread
 * is updated in place (case-d corrections). An existing AWAITING_PAYMENT
 * order is cancelled/expired and replaced with a fresh draft.
 */
export async function createDraftOrderFromParse(
  params: CreateDraftOrderParams,
): Promise<DraftOrderOutcome> {
  const supabase = params.supabase ?? createAdminClient();
  const parse = params.parseResult;

  const billingSelect =
    "stripe_subscription_status, closed_at, dispute_balance_hold, delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence";
  let { data: billing, error: billingError } = await supabase
    .from("businesses")
    .select(`${billingSelect}, next_day_enabled`)
    .eq("id", params.businessId)
    .is("deleted_at", null)
    .maybeSingle();
  if (
    billingError &&
    isMissingColumnError(billingError.message, "next_day_enabled")
  ) {
    const retry = await supabase
      .from("businesses")
      .select(billingSelect)
      .eq("id", params.businessId)
      .is("deleted_at", null)
      .maybeSingle();
    billing = retry.data as typeof billing;
  }
  if (
    !canAcceptOrders({
      stripe_subscription_status:
        (billing?.stripe_subscription_status as string | null) ?? null,
      closed_at: (billing?.closed_at as string | null) ?? null,
      dispute_balance_hold:
        (billing?.dispute_balance_hold as boolean | null) ?? false,
    })
  ) {
    return { action: "ignored", reason: "shop_unavailable" };
  }
  const deliverySettings = parseShopDeliverySettings(billing ?? {});

  if (parse.intent === "question" || parse.intent === "other") {
    return { action: "ignored", reason: "not_order_intent" };
  }

  if (parse.intent !== "order") {
    return { action: "ignored", reason: "not_order_intent" };
  }

  if (!parse.items.length) {
    return { action: "ignored", reason: "empty_items" };
  }

  const replyPrefix = params.buyerReplyPrefix ?? null;
  const lang = await getCustomerPreferredLanguage(supabase, params.customerId);

  const gate = await evaluateConfirmGate(supabase, params.businessId, parse, lang);
  if (!gate.ok) {
    const baseClarification =
      parse.clarification_message?.trim() ||
      gate.fallbackMessage ||
      t("draft.clarification_unsure", lang);
    const unmatched =
      /couldn't match|pas pu associer|not in our catalogue|pas trouvé/i.test(
        baseClarification,
      );
    const withLink = unmatched
      ? await maybeAppendSuggestedShopLink({
          supabase,
          businessId: params.businessId,
          threadId: params.threadId,
          customerId: params.customerId,
          messageText: parse.items
            .map((item) => item.product_query || "")
            .join(" "),
          lang,
          reply: baseClarification,
          suggestReason: "unmatched",
        })
      : baseClarification;
    const message = withReplyPrefix(replyPrefix, withLink);
    try {
      const sent = await sendWhatsAppMessage({
        businessId: params.businessId,
        toPhoneE164: params.customerPhoneE164,
        text: message,
        threadId: params.threadId,
        customerId: params.customerId,
        supabase,
        audience: "buyer",
        scheduleOutboundRetry: false,
      });
      return {
        action: "clarification_sent",
        message,
        outboundMessageId: sent.messageId,
      };
    } catch (error) {
      const err = error instanceof Error ? error.message : String(error);
      console.error("[orders] Clarification send failed (persisted)", {
        error: err,
      });
      if (params.inboundMessageId && !params.skipReplayEnqueue) {
        await enqueuePendingReplay({
          supabase,
          inboundMessageId: params.inboundMessageId,
          businessId: params.businessId,
          customerId: params.customerId,
          threadId: params.threadId,
          lastError: err,
        }).catch(() => undefined);
      }
      return {
        action: "clarification_sent",
        message,
        outboundMessageId: "",
      };
    }
  }

  const shortages = gate.lines.filter(
    (line) => line.trackInventory && line.available < line.quantity,
  );
  if (shortages.length > 0) {
    const baseShortage = formatStockShortageMessage(shortages, lang);
    const withLink = await maybeAppendSuggestedShopLink({
      supabase,
      businessId: params.businessId,
      threadId: params.threadId,
      customerId: params.customerId,
      messageText: parse.items.map((item) => item.product_query || "").join(" "),
      lang,
      reply: baseShortage,
      suggestReason: "out_of_stock",
    });
    const message = withReplyPrefix(replyPrefix, withLink);
    try {
      const sent = await sendWhatsAppMessage({
        businessId: params.businessId,
        toPhoneE164: params.customerPhoneE164,
        text: message,
        threadId: params.threadId,
        customerId: params.customerId,
        supabase,
        audience: "buyer",
        scheduleOutboundRetry: false,
      });
      return {
        action: "stock_shortage",
        message,
        outboundMessageId: sent.messageId,
        shortages: shortages.map((line) => ({
          productName: line.productName,
          variantLabel: line.variantLabel,
          requested: line.quantity,
          available: line.available,
        })),
      };
    } catch (error) {
      const err = error instanceof Error ? error.message : String(error);
      console.error("[orders] Stock shortage send failed (persisted)", {
        error: err,
      });
      if (params.inboundMessageId && !params.skipReplayEnqueue) {
        await enqueuePendingReplay({
          supabase,
          inboundMessageId: params.inboundMessageId,
          businessId: params.businessId,
          customerId: params.customerId,
          threadId: params.threadId,
          lastError: err,
        }).catch(() => undefined);
      }
      return {
        action: "stock_shortage",
        message,
        outboundMessageId: "",
        shortages: shortages.map((line) => ({
          productName: line.productName,
          variantLabel: line.variantLabel,
          requested: line.quantity,
          available: line.available,
        })),
      };
    }
  }

  const totalPence = gate.lines.reduce(
    (sum, line) => sum + line.unitPricePence * line.quantity,
    0,
  );

  const packed = packParcels(
    gate.lines.map((line) => ({
      sizeClass: line.sizeClass,
      weightGrams: line.weightGrams,
      quantity: line.quantity,
      fitsDelivery: line.fitsDelivery,
    })),
  );
  if (!packed.ok && !deliverySettings.collectEnabled) {
    const buyerMsg = t("draft.delivery_choice_escalate_buyer", lang);
    const sent = await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: params.customerPhoneE164,
      text: withReplyPrefix(replyPrefix, buyerMsg),
      threadId: params.threadId,
      customerId: params.customerId,
      supabase,
      audience: "buyer",
      scheduleOutboundRetry: false,
    });
    await notifySellerOfUnclearDeliveryChoice({
      businessId: params.businessId,
      orderRef: "too-heavy",
      customerPhoneE164: params.customerPhoneE164,
      buyerReply: "Order is too heavy for delivery and this shop does not offer collection.",
      supabase,
    }).catch((err) => {
      console.error(
        "[draft] too-heavy escalate notify failed",
        err instanceof Error ? err.message : String(err),
      );
    });
    return {
      action: "clarification_sent",
      message: buyerMsg,
      outboundMessageId: sent.messageId,
    };
  }

  const orderSettings = settingsForPackResult(deliverySettings, packed);
  const draftParcels: PackedParcel[] | null = packed.ok ? packed.parcels : null;

  // When both options are offered, buyer must choose before confirming —
  // clear any previous choice on draft create/update. When only one option
  // exists, pre-set it so the YES flow continues unchanged.
  const singleMethod: DeliveryMethod | null =
    orderSettings.collectEnabled && !orderSettings.deliveryEnabled
      ? "collect"
      : orderSettings.deliveryEnabled &&
          !orderSettings.collectEnabled &&
          !nextDayOffered(orderSettings)
        ? "delivery"
        : null;
  const bothOptions = offersDeliveryChoice(orderSettings);
  const draftDeliveryMethod = bothOptions ? null : singleMethod;
  const draftSizeClass = draftParcels
    ? largestParcelSize(draftParcels)
    : orderSizeClass(
        gate.lines.map((line) => ({ size_class: line.sizeClass })),
      );
  const draftDeliveryFields = orderDeliveryPersistFields({
    settings: orderSettings,
    goodsTotalPence: totalPence,
    sizeClass: draftSizeClass,
    method: draftDeliveryMethod,
    parcels: draftParcels,
  });

  const existing = await findPendingDraft(
    supabase,
    params.businessId,
    params.threadId,
  );
  const welcomeBackCreatedAt =
    existing && isDraftStale(existing.updated_at) ? existing.created_at : null;

  let orderId: string;
  let orderRef: string;
  let action: "draft_created" | "draft_updated";
  let supersededOrderId: string | undefined;
  /** Snapshot so a failed confirmation can restore what the buyer last saw. */
  let previousDraft: {
    totalPence: number;
    items: Array<{
      product_variant_id: string;
      quantity: number;
      unit_price_pence: number;
      cost_pence_snapshot: number | null;
    }>;
  } | null = null;

  if (existing) {
    orderId = existing.id;
    orderRef = existing.order_ref;
    action = "draft_updated";

    const { data: priorItems } = await supabase
      .from("order_items")
      .select("product_variant_id, quantity, unit_price_pence, cost_pence_snapshot")
      .eq("order_id", orderId);
    previousDraft = {
      totalPence: existing.total_pence,
      items: (priorItems ?? []).map((row) => ({
        product_variant_id: row.product_variant_id as string,
        quantity: row.quantity as number,
        unit_price_pence: row.unit_price_pence as number,
        cost_pence_snapshot:
          typeof row.cost_pence_snapshot === "number"
            ? row.cost_pence_snapshot
            : null,
      })),
    };

    const { error: deleteError } = await supabase
      .from("order_items")
      .delete()
      .eq("order_id", orderId);
    if (deleteError) {
      throw new Error(`Failed to clear draft items: ${deleteError.message}`);
    }

    const draftUpdate = {
      total_pence: totalPence,
      ai_parse_confidence: parse.confidence,
      customer_id: params.customerId,
      channel: "whatsapp",
      status: ORDER_STATUS.PENDING_CONFIRMATION,
      delivery_method: draftDeliveryMethod,
      delivery_fee_pence: draftDeliveryFields.delivery_fee_pence,
      delivery_size_class: draftDeliveryFields.delivery_size_class,
      delivery_courier_cost_pence:
        draftDeliveryFields.delivery_courier_cost_pence,
      delivery_parcels: draftDeliveryFields.delivery_parcels,
      delivery_service: draftDeliveryFields.delivery_service,
    };
    let { error: updateError } = await supabase
      .from("orders")
      .update(draftUpdate)
      .eq("id", orderId);
    if (
      updateError &&
      isMissingColumnError(updateError.message, "delivery_service")
    ) {
      const { delivery_service: _svc, ...withoutService } = draftUpdate;
      const retry = await supabase
        .from("orders")
        .update(withoutService)
        .eq("id", orderId);
      updateError = retry.error;
    }
    if (
      updateError &&
      isMissingColumnError(updateError.message, "delivery_parcels")
    ) {
      const { delivery_parcels: _ignored, delivery_service: _svc, ...withoutParcels } =
        draftUpdate;
      const retry = await supabase
        .from("orders")
        .update(withoutParcels)
        .eq("id", orderId);
      updateError = retry.error;
    }
    if (updateError) {
      throw new Error(`Failed to update draft order: ${updateError.message}`);
    }

    await insertStatusHistory(supabase, {
      orderId,
      businessId: params.businessId,
      fromStatus: ORDER_STATUS.PENDING_CONFIRMATION,
      toStatus: ORDER_STATUS.PENDING_CONFIRMATION,
    });
  } else {
    const awaiting = await findAwaitingPaymentForThread(
      supabase,
      params.businessId,
      params.threadId,
    );
    if (awaiting) {
      const cancelled = await cancelAwaitingPaymentOrder({
        supabase,
        businessId: params.businessId,
        orderId: awaiting.id,
        notifyBuyer: false,
      });
      if (cancelled.action === "error") {
        throw new Error(
          `Failed to supersede unpaid order: ${cancelled.error}`,
        );
      }
      supersededOrderId = awaiting.id;
    }

    orderRef = generateOrderRef();
    const draftInsert = {
      business_id: params.businessId,
      customer_id: params.customerId,
      channel: "whatsapp",
      status: ORDER_STATUS.PENDING_CONFIRMATION,
      ai_parse_confidence: parse.confidence,
      total_pence: totalPence,
      order_ref: orderRef,
      thread_id: params.threadId,
      delivery_method: draftDeliveryMethod,
      delivery_fee_pence: draftDeliveryFields.delivery_fee_pence,
      delivery_size_class: draftDeliveryFields.delivery_size_class,
      delivery_courier_cost_pence:
        draftDeliveryFields.delivery_courier_cost_pence,
      delivery_parcels: draftDeliveryFields.delivery_parcels,
      delivery_service: draftDeliveryFields.delivery_service,
    };
    let { data: created, error: createError } = await supabase
      .from("orders")
      .insert(draftInsert)
      .select("id")
      .single();
    if (
      createError &&
      isMissingColumnError(createError.message, "delivery_service")
    ) {
      const { delivery_service: _svc, ...withoutService } = draftInsert;
      const retry = await supabase
        .from("orders")
        .insert(withoutService)
        .select("id")
        .single();
      created = retry.data;
      createError = retry.error;
    }
    if (
      createError &&
      isMissingColumnError(createError.message, "delivery_parcels")
    ) {
      const { delivery_parcels: _ignored, delivery_service: _svc, ...withoutParcels } =
        draftInsert;
      const retry = await supabase
        .from("orders")
        .insert(withoutParcels)
        .select("id")
        .single();
      created = retry.data;
      createError = retry.error;
    }
    if (createError || !created) {
      throw new Error(
        `Failed to create draft order: ${createError?.message ?? "no row"}`,
      );
    }
    orderId = created.id;
    action = "draft_created";

    await insertStatusHistory(supabase, {
      orderId,
      businessId: params.businessId,
      fromStatus: null,
      toStatus: ORDER_STATUS.PENDING_CONFIRMATION,
    });
  }

  await touchCustomerLastActivity(supabase, params.customerId);

  const itemRows = gate.lines.map((line) => ({
    order_id: orderId,
    business_id: params.businessId,
    product_variant_id: line.variantId,
    quantity: line.quantity,
    unit_price_pence: line.unitPricePence,
    cost_pence_snapshot: line.costPenceSnapshot,
  }));

  const { error: itemsError } = await supabase
    .from("order_items")
    .insert(itemRows);
  if (itemsError) {
    throw new Error(`Failed to insert order items: ${itemsError.message}`);
  }

  let lastTimeOrderId: string | null = null;
  let confirmationBody = formatConfirmationMessage(
    gate.lines,
    totalPence,
    lang,
    orderSettings,
    draftDeliveryMethod,
    draftSizeClass,
    draftParcels,
    liveStandardEstimate(
      await loadDispatchSchedule(supabase, params.businessId),
    ),
    liveServiceEstimate(
      await loadDispatchSchedule(supabase, params.businessId),
      "next_day",
    ),
    null,
    welcomeBackCreatedAt,
  );
  if (action === "draft_created") {
    const lastTime = await buildLastTimePrefix({
      supabase,
      businessId: params.businessId,
      threadId: params.threadId,
      lang,
      newVariantIds: gate.lines.map((line) => line.variantId),
    });
    if (lastTime) {
      lastTimeOrderId = lastTime.orderId;
      confirmationBody = `${lastTime.line}\n\n${confirmationBody}`;
    }
  }
  const confirmationMessage = withReplyPrefix(replyPrefix, confirmationBody);
  const templateItems = gate.lines
    .map((line) => {
      const label = line.variantLabel ? ` (${line.variantLabel})` : "";
      return `${line.quantity}× ${line.productName}${label}`;
    })
    .join(", ");

  let outboundMessageId = "";
  let sendError: string | undefined;
  try {
    const sent = await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: params.customerPhoneE164,
      text: confirmationMessage,
      threadId: params.threadId,
      customerId: params.customerId,
      supabase,
      audience: "buyer",
      scheduleOutboundRetry: false,
      templateLanguage: lang,
      template: {
        key: "order_confirmation_needed",
        variables: {
          items: templateItems,
          total: formatPence(totalPence),
        },
      },
      retryContext: {
        kind: "draft_confirmation",
        orderId,
        orderRef,
        totalPence,
        itemSignature: buildDraftItemSignature(
          itemRows.map((row) => ({
            product_variant_id: row.product_variant_id,
            quantity: row.quantity,
            unit_price_pence: row.unit_price_pence,
          })),
        ),
      },
    });
    outboundMessageId = sent.messageId;
    if (lastTimeOrderId) {
      await markDraftLastTimeShown(supabase, lastTimeOrderId);
    }
    console.info("[orders] Draft confirmation sent", {
      action,
      orderId,
      orderRef,
      totalPence,
      outboundMessageId: sent.messageId,
      deliveryStatus: sent.deliveryStatus,
    });
  } catch (error) {
    sendError = error instanceof Error ? error.message : String(error);
    console.error("[orders] Draft confirmation send failed — reverting draft", {
      action,
      orderId,
      orderRef,
      error: sendError,
    });
    await revertUndeliveredDraft(supabase, {
      action,
      orderId,
      businessId: params.businessId,
      previousDraft,
    });
    if (params.inboundMessageId && !params.skipReplayEnqueue) {
      try {
        await enqueuePendingReplay({
          supabase,
          inboundMessageId: params.inboundMessageId,
          businessId: params.businessId,
          customerId: params.customerId,
          threadId: params.threadId,
          lastError: sendError,
          delayMinutes: 30,
        });
      } catch (enqueueError) {
        console.error("[orders] pending_replay enqueue failed", {
          inboundMessageId: params.inboundMessageId,
          error:
            enqueueError instanceof Error
              ? enqueueError.message
              : String(enqueueError),
        });
      }
    }
  }

  return {
    action,
    orderId,
    orderRef,
    // After revert, report the totals the buyer still has (previous) when
    // an update failed; otherwise the new totals.
    totalPence:
      sendError && previousDraft ? previousDraft.totalPence : totalPence,
    outboundMessageId,
    confirmationMessage,
    ...(sendError ? { sendError } : {}),
    ...(supersededOrderId ? { supersededOrderId } : {}),
  };
}

/**
 * Keep draft state aligned with what the buyer last received.
 * - draft_updated + failed send → restore previous items/total
 * - draft_created + failed send → cancel the unseen draft
 */
async function revertUndeliveredDraft(
  supabase: SupabaseClient,
  params: {
    action: "draft_created" | "draft_updated";
    orderId: string;
    businessId: string;
    previousDraft: {
      totalPence: number;
      items: Array<{
        product_variant_id: string;
        quantity: number;
        unit_price_pence: number;
        cost_pence_snapshot: number | null;
      }>;
    } | null;
  },
): Promise<void> {
  if (params.action === "draft_updated" && params.previousDraft) {
    await supabase.from("order_items").delete().eq("order_id", params.orderId);
    if (params.previousDraft.items.length) {
      await supabase.from("order_items").insert(
        params.previousDraft.items.map((item) => ({
          order_id: params.orderId,
          business_id: params.businessId,
          product_variant_id: item.product_variant_id,
          quantity: item.quantity,
          unit_price_pence: item.unit_price_pence,
          cost_pence_snapshot: item.cost_pence_snapshot,
        })),
      );
    }
    await supabase
      .from("orders")
      .update({
        total_pence: params.previousDraft.totalPence,
        status: ORDER_STATUS.PENDING_CONFIRMATION,
      })
      .eq("id", params.orderId);
    console.info("[orders] Reverted draft to last delivered contents", {
      orderId: params.orderId,
      totalPence: params.previousDraft.totalPence,
      itemCount: params.previousDraft.items.length,
    });
    return;
  }

  if (params.action === "draft_created") {
    await supabase.from("order_items").delete().eq("order_id", params.orderId);
    const cancelUpdate = {
      status: ORDER_STATUS.CANCELLED,
      stale_prompt_at: null,
      stale_prompt_parse: null,
    };
    let { error: cancelError } = await supabase
      .from("orders")
      .update(cancelUpdate)
      .eq("id", params.orderId);
    if (
      cancelError &&
      (isMissingColumnError(cancelError.message, "stale_prompt_at") ||
        isMissingColumnError(cancelError.message, "stale_prompt_parse"))
    ) {
      await supabase
        .from("orders")
        .update({ status: ORDER_STATUS.CANCELLED })
        .eq("id", params.orderId);
    }
    await insertStatusHistory(supabase, {
      orderId: params.orderId,
      businessId: params.businessId,
      fromStatus: ORDER_STATUS.PENDING_CONFIRMATION,
      toStatus: ORDER_STATUS.CANCELLED,
    });
    console.info("[orders] Cancelled undelivered new draft", {
      orderId: params.orderId,
    });
  }
}

async function evaluateConfirmGate(
  supabase: SupabaseClient,
  businessId: string,
  parse: OrderParseResult,
  lang: string,
): Promise<
  | { ok: true; lines: ResolvedLine[] }
  | { ok: false; fallbackMessage: string }
> {
  if (parse.needs_clarification) {
    return {
      ok: false,
      fallbackMessage: t("draft.clarification_need_detail", lang),
    };
  }

  if (parse.confidence < CONFIRM_THRESHOLD) {
    return {
      ok: false,
      fallbackMessage: t("draft.clarification_low_confidence", lang),
    };
  }

  const lines: ResolvedLine[] = [];

  for (const item of parse.items) {
    const resolved = await resolveLine(supabase, businessId, item, lang);
    if (!resolved.ok) {
      return { ok: false, fallbackMessage: resolved.fallbackMessage };
    }
    lines.push(resolved.line);
  }

  return { ok: true, lines };
}

async function resolveLine(
  supabase: SupabaseClient,
  businessId: string,
  item: OrderParseItem,
  lang: string,
): Promise<
  | { ok: true; line: ResolvedLine }
  | { ok: false; fallbackMessage: string }
> {
  if (!item.matched_product_id) {
    return {
      ok: false,
      fallbackMessage: t("draft.clarification_unmatched", lang, {
        query: item.product_query,
      }),
    };
  }
  if (item.match_confidence < CONFIRM_THRESHOLD) {
    return {
      ok: false,
      fallbackMessage: t("draft.clarification_confirm_product", lang, {
        query: item.product_query,
      }),
    };
  }

  const productSelectWithMeasurements =
    "id, name, price_pence, active, deleted_at, size_class, weight_grams, length_mm, width_mm, height_mm, product_variants(id, label, stock_quantity, reserved_quantity, track_inventory, deleted_at, avg_cost_pence)";
  const productSelectWithWeight =
    "id, name, price_pence, active, deleted_at, size_class, weight_grams, product_variants(id, label, stock_quantity, reserved_quantity, track_inventory, deleted_at, avg_cost_pence)";
  const productSelectNoWeight =
    "id, name, price_pence, active, deleted_at, size_class, product_variants(id, label, stock_quantity, reserved_quantity, track_inventory, deleted_at, avg_cost_pence)";
  let { data: product, error: productError } = await supabase
    .from("products")
    .select(productSelectWithMeasurements)
    .eq("id", item.matched_product_id)
    .eq("business_id", businessId)
    .maybeSingle();
  if (productError) {
    const retryWeight = await supabase
      .from("products")
      .select(productSelectWithWeight)
      .eq("id", item.matched_product_id)
      .eq("business_id", businessId)
      .maybeSingle();
    product = retryWeight.data as typeof product;
    productError = retryWeight.error;
  }
  if (productError) {
    const retry = await supabase
      .from("products")
      .select(productSelectNoWeight)
      .eq("id", item.matched_product_id)
      .eq("business_id", businessId)
      .maybeSingle();
    product = retry.data as typeof product;
    productError = retry.error;
  }

  if (productError || !product || product.deleted_at || !product.active) {
    return {
      ok: false,
      fallbackMessage: t("draft.clarification_not_in_catalogue", lang, {
        query: item.product_query,
      }),
    };
  }

  const variants = (
    (product.product_variants as Array<{
      id: string;
      label: string | null;
      stock_quantity: number;
      reserved_quantity: number;
      track_inventory: boolean;
      deleted_at: string | null;
      avg_cost_pence: number | null;
    }> | null) ?? []
  ).filter((variant) => !variant.deleted_at);

  let variant = item.matched_variant_id
    ? variants.find((v) => v.id === item.matched_variant_id)
    : undefined;

  // Products with variants require an explicit matched variant.
  if (variants.length > 0 && !variant) {
    if (variants.length === 1 && !item.matched_variant_id) {
      variant = variants[0];
    } else {
      return {
        ok: false,
        fallbackMessage: t("draft.clarification_which_option", lang, {
          product: product.name as string,
          options: variants.map((v) => v.label).join(", "),
        }),
      };
    }
  }

  if (!variant) {
    return {
      ok: false,
      fallbackMessage: t("draft.clarification_no_option", lang, {
        product: product.name as string,
      }),
    };
  }

  const quantity =
    typeof item.quantity === "number" && item.quantity > 0
      ? Math.floor(item.quantity)
      : 1;
  const available = Math.max(
    0,
    (variant.stock_quantity ?? 0) - (variant.reserved_quantity ?? 0),
  );

  return {
    ok: true,
    line: {
      productId: product.id as string,
      variantId: variant.id,
      productName: product.name as string,
      variantLabel: variant.label,
      quantity,
      unitPricePence: product.price_pence as number,
      costPenceSnapshot:
        typeof variant.avg_cost_pence === "number" ? variant.avg_cost_pence : null,
      matchConfidence: item.match_confidence,
      trackInventory: variant.track_inventory === true,
      available,
      sizeClass: parseSizeClass(
        (product as { size_class?: string | null }).size_class,
      ),
      weightGrams:
        typeof (product as { weight_grams?: number | null }).weight_grams ===
        "number"
          ? (product as { weight_grams: number }).weight_grams
          : null,
      fitsDelivery: productFitsDelivery({
        lengthMm: (product as { length_mm?: number | null }).length_mm,
        widthMm: (product as { width_mm?: number | null }).width_mm,
        heightMm: (product as { height_mm?: number | null }).height_mm,
        weightGrams:
          typeof (product as { weight_grams?: number | null }).weight_grams ===
          "number"
            ? (product as { weight_grams: number }).weight_grams
            : null,
      }),
    },
  };
}

function withWelcomeBackLine(
  message: string,
  lang: string,
  createdAt?: string | null,
): string {
  if (!createdAt) return message;
  const line = t("draft.welcome_back_line", lang, {
    day: draftWeekdayName(createdAt, lang),
  });
  return `${line}\n\n${message}`;
}

async function findPendingDraft(
  supabase: SupabaseClient,
  businessId: string,
  threadId: string,
): Promise<{
  id: string;
  order_ref: string;
  total_pence: number;
  created_at: string;
  updated_at: string;
} | null> {
  const { data, error } = await supabase
    .from("orders")
    .select("id, order_ref, total_pence, created_at, updated_at")
    .eq("business_id", businessId)
    .eq("thread_id", threadId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    throw new Error(`Draft lookup failed: ${error.message}`);
  }
  if (!data) return null;
  return {
    id: data.id as string,
    order_ref: data.order_ref as string,
    total_pence: (data.total_pence as number) ?? 0,
    created_at: data.created_at as string,
    updated_at: data.updated_at as string,
  };
}

async function insertStatusHistory(
  supabase: SupabaseClient,
  params: {
    orderId: string;
    businessId: string;
    fromStatus: string | null;
    toStatus: string;
  },
) {
  const { error } = await supabase.from("order_status_history").insert({
    order_id: params.orderId,
    business_id: params.businessId,
    from_status: params.fromStatus,
    to_status: params.toStatus,
  });
  if (error) {
    console.error("[orders] Failed to write status history", error.message);
  }
}

export function generateOrderRef(): string {
  return `TF-${randomBytes(4).toString("hex").toUpperCase()}`;
}

async function maybeAppendSuggestedShopLink(params: {
  supabase: SupabaseClient;
  businessId: string;
  threadId: string;
  customerId: string;
  messageText: string;
  lang: string;
  reply: string;
  suggestReason: "unmatched" | "out_of_stock";
}): Promise<string> {
  try {
    const { data } = await params.supabase
      .from("businesses")
      .select("shop_link_in_chats")
      .eq("id", params.businessId)
      .maybeSingle();
    const mode = parseShopLinkMode(data?.shop_link_in_chats);
    const decision = await resolveShopLinkShare({
      businessId: params.businessId,
      threadId: params.threadId,
      customerId: params.customerId,
      messageText: params.messageText,
      lang: params.lang,
      mode,
      aiShare: { share_link: "none", share_product_id: null },
      suggestReason: params.suggestReason,
      supabase: params.supabase,
    });
    return applyShopLinkToReply({
      reply: params.reply,
      decision,
      lang: params.lang,
    }).reply;
  } catch (error) {
    console.error(
      "[orders] shop link append failed",
      error instanceof Error ? error.message : String(error),
    );
    return params.reply;
  }
}

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** Same item lines as draft.confirmation. */
export function formatDraftPence(pence: number): string {
  return formatPence(pence);
}

function formatItemLines(
  lines: Array<{
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPricePence: number;
  }>,
): string {
  return lines
    .map((line) => {
      const label = line.variantLabel ? ` (${line.variantLabel})` : "";
      const lineTotal = formatPence(line.unitPricePence * line.quantity);
      return `• ${line.quantity}× ${line.productName}${label} — ${lineTotal}`;
    })
    .join("\n");
}

export function formatDraftItemLines(
  lines: Array<{
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPricePence: number;
  }>,
): string {
  return formatItemLines(lines);
}

export async function resolveConfirmableDraftLines(
  supabase: SupabaseClient,
  businessId: string,
  parse: OrderParseResult,
  lang: string,
): Promise<
  | {
      ok: true;
      lines: Array<{
        productId: string;
        variantId: string;
        productName: string;
        variantLabel: string | null;
        quantity: number;
        unitPricePence: number;
        matchConfidence: number;
      }>;
    }
  | { ok: false; fallbackMessage: string }
> {
  const gate = await evaluateConfirmGate(supabase, businessId, parse, lang);
  if (!gate.ok) return gate;
  return {
    ok: true,
    lines: gate.lines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      productName: line.productName,
      variantLabel: line.variantLabel,
      quantity: line.quantity,
      unitPricePence: line.unitPricePence,
      matchConfidence: line.matchConfidence,
    })),
  };
}

/** Exposed for tests / verify scripts. */
export function buildDraftConfirmationText(
  lines: Array<{
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPricePence: number;
    sizeClass?: SizeClass;
    weightGrams?: number | null;
  }>,
  goodsTotalPence: number,
  lang: string,
  settings?: ShopDeliverySettings | null,
  chosenMethod?: DeliveryMethod | null,
  sizeClass?: SizeClass,
  estimate?: DeliveryEstimate | null,
  nextDayEstimate?: DeliveryEstimate | null,
  chosenService?: DeliveryService | null,
  welcomeBackCreatedAt?: string | null,
): string {
  return formatConfirmationMessage(
    lines.map((line) => ({
      productId: "",
      variantId: "",
      matchConfidence: 1,
      trackInventory: false,
      available: 999,
      productName: line.productName,
      variantLabel: line.variantLabel,
      quantity: line.quantity,
      unitPricePence: line.unitPricePence,
      costPenceSnapshot: null,
      sizeClass: line.sizeClass ?? sizeClass ?? "small",
      weightGrams: line.weightGrams ?? null,
      fitsDelivery: productFitsDelivery({
        weightGrams: line.weightGrams ?? null,
      }),
    })),
    goodsTotalPence,
    lang,
    settings,
    chosenMethod,
    sizeClass,
    undefined,
    estimate ?? liveStandardEstimate(defaultDispatchSchedule()),
    nextDayEstimate ??
      liveServiceEstimate(defaultDispatchSchedule(), "next_day"),
    chosenService,
    welcomeBackCreatedAt,
  );
}

function formatConfirmationMessage(
  lines: ResolvedLine[],
  goodsTotalPence: number,
  lang: string,
  settings?: ShopDeliverySettings | null,
  chosenMethod?: DeliveryMethod | null,
  sizeClassOverride?: SizeClass,
  parcelsOverride?: PackedParcel[] | null,
  estimate?: DeliveryEstimate | null,
  nextDayEstimate?: DeliveryEstimate | null,
  chosenService?: DeliveryService | null,
  welcomeBackCreatedAt?: string | null,
): string {
  const items = formatItemLines(lines);
  const packed = packParcels(
    lines.map((line) => ({
      sizeClass: line.sizeClass,
      weightGrams: line.weightGrams,
      quantity: line.quantity,
      fitsDelivery: line.fitsDelivery,
    })),
  );
  const parcels =
    parcelsOverride ?? (packed.ok ? packed.parcels : null);
  const sizeClass =
    sizeClassOverride ??
    (parcels
      ? largestParcelSize(parcels)
      : orderSizeClass(lines.map((line) => ({ size_class: line.sizeClass }))));
  const quoteSettings =
    settings && packed.ok === false
      ? settingsForPackResult(settings, packed)
      : settings;

  if (!quoteSettings || offersNoDeliveryOptions(quoteSettings)) {
    return t("draft.confirmation", lang, {
      items,
      total: formatPence(goodsTotalPence),
    });
  }

  const both = offersDeliveryChoice(quoteSettings);
  const method = chosenMethod ?? null;

  // Choice required and none yet: ask the numbered question.
  if (both && method == null) {
    const gap = freeDeliveryGapPence(quoteSettings, goodsTotalPence);
    const thresholdGap = gap
      ? `\n${t("draft.delivery_threshold_gap", lang, {
          amount: formatPence(gap),
        })}`
      : "";
    if (nextDayOffered(quoteSettings)) {
      return withWelcomeBackLine(
        t("draft.delivery_choice_pending_nextday", lang, {
          items,
          goods: formatPence(goodsTotalPence),
          options: formatDeliveryChoiceList({
            settings: quoteSettings,
            goodsTotalPence,
            sizeClass,
            parcels,
            lang,
            standardEstimate: estimate,
            nextDayEstimate,
          }),
          threshold_gap: thresholdGap,
        }),
        lang,
        welcomeBackCreatedAt,
      );
    }
    const free = isDeliveryFree(quoteSettings, goodsTotalPence);
    const parcelCount = parcels?.length ?? 1;
    const paidLine =
      parcelCount > 1
        ? t("draft.delivery_line_paid_parcels", lang, {
            count: parcelCount,
            amount: formatPence(
              deliveryChargePence(
                quoteSettings,
                goodsTotalPence,
                sizeClass,
                parcels,
              ),
            ),
          })
        : t("draft.delivery_line_paid", lang, {
            amount: formatPence(
              deliveryChargePence(
                quoteSettings,
                goodsTotalPence,
                sizeClass,
                parcels,
              ),
            ),
          });
    const amountDisplay = free
      ? t("draft.delivery_line_free", lang)
      : formatPence(
          deliveryChargePence(
            quoteSettings,
            goodsTotalPence,
            sizeClass,
            parcels,
          ),
        );
    const deliveryLine = free
      ? t("draft.delivery_line_free", lang)
      : paidLine;

    return withWelcomeBackLine(
      t("draft.delivery_choice_pending", lang, {
        items,
        goods: formatPence(goodsTotalPence),
        delivery_line: deliveryLine,
        amount: amountDisplay,
        threshold_gap: thresholdGap,
      }),
      lang,
      welcomeBackCreatedAt,
    );
  }

  // single option or choice already made
  const effectiveMethod: DeliveryMethod | null =
    method ??
    (quoteSettings.collectEnabled && !quoteSettings.deliveryEnabled
      ? "collect"
      : quoteSettings.deliveryEnabled &&
          !quoteSettings.collectEnabled &&
          !nextDayOffered(quoteSettings)
        ? "delivery"
        : null);
  const service: DeliveryService =
    effectiveMethod === "delivery" && chosenService === "next_day"
      ? "next_day"
      : "standard";

  const deliveryLine = formatDeliveryLine({
    settings: quoteSettings,
    goodsTotalPence,
    method: effectiveMethod,
    sizeClass,
    parcels,
    lang,
    service,
    estimate: service === "next_day" ? (nextDayEstimate ?? estimate) : estimate,
  });
  if (!deliveryLine) {
    return t("draft.confirmation", lang, {
      items,
      total: formatPence(goodsTotalPence),
    });
  }

  const fee =
    effectiveMethod == null
      ? 0
      : feeForDeliveryMethod(
          quoteSettings,
          goodsTotalPence,
          effectiveMethod,
          sizeClass,
          parcels,
          service,
        );
  return t("draft.confirmation_with_breakdown", lang, {
    items,
    goods: formatPence(goodsTotalPence),
    delivery_line: deliveryLine,
    total: formatPence(goodsTotalPence + fee),
  });
}

function formatStockShortageMessage(
  lines: ResolvedLine[],
  lang: string,
): string {
  const details = lines
    .filter((line) => line.trackInventory && line.available < line.quantity)
    .map((line) => {
      const label = line.variantLabel ? ` (${line.variantLabel})` : "";
      const name = `${line.productName}${label}`;
      if (line.available <= 0) {
        return t("draft.stock_out", lang, { name });
      }
      return t("draft.stock_partial", lang, {
        name,
        available: line.available,
        requested: line.quantity,
      });
    })
    .join("\n");

  return t("draft.stock_shortage", lang, { details });
}

/**
 * Buyer-facing draft/clarification text the live pipeline would send, without
 * creating an order or sending WhatsApp.
 */
export async function previewDraftBuyerReply(
  supabase: SupabaseClient,
  businessId: string,
  parse: OrderParseResult,
  lang: string = "en",
): Promise<{
  action: "ignored" | "clarification" | "stock_shortage" | "draft_confirmation";
  reply: string | null;
}> {
  if (parse.intent !== "order") {
    return { action: "ignored", reply: null };
  }
  if (!parse.items.length) {
    return { action: "ignored", reply: null };
  }

  const gate = await evaluateConfirmGate(supabase, businessId, parse, lang);
  if (!gate.ok) {
    return {
      action: "clarification",
      reply:
        parse.clarification_message?.trim() ||
        gate.fallbackMessage ||
        t("draft.clarification_unsure", lang),
    };
  }

  const shortages = gate.lines.filter(
    (line) => line.trackInventory && line.available < line.quantity,
  );
  if (shortages.length > 0) {
    return {
      action: "stock_shortage",
      reply: formatStockShortageMessage(shortages, lang),
    };
  }

  const totalPence = gate.lines.reduce(
    (sum, line) => sum + line.unitPricePence * line.quantity,
    0,
  );

  const bizSelect =
    "delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence";
  let { data: biz, error: bizError } = await supabase
    .from("businesses")
    .select(`${bizSelect}, next_day_enabled`)
    .eq("id", businessId)
    .maybeSingle();
  if (bizError && isMissingColumnError(bizError.message, "next_day_enabled")) {
    const retry = await supabase
      .from("businesses")
      .select(bizSelect)
      .eq("id", businessId)
      .maybeSingle();
    biz = retry.data as typeof biz;
  }
  const settings = parseShopDeliverySettings(biz ?? {});
  const packed = packParcels(
    gate.lines.map((line) => ({
      sizeClass: line.sizeClass,
      weightGrams: line.weightGrams,
      quantity: line.quantity,
      fitsDelivery: line.fitsDelivery,
    })),
  );
  const orderSettings = settingsForPackResult(settings, packed);
  const parcels = packed.ok ? packed.parcels : null;
  const singleMethod: DeliveryMethod | null =
    orderSettings.collectEnabled && !orderSettings.deliveryEnabled
      ? "collect"
      : orderSettings.deliveryEnabled &&
          !orderSettings.collectEnabled &&
          !nextDayOffered(orderSettings)
        ? "delivery"
        : null;
  const chosen = offersDeliveryChoice(orderSettings) ? null : singleMethod;
  const sizeClass = parcels
    ? largestParcelSize(parcels)
    : orderSizeClass(
        gate.lines.map((line) => ({ size_class: line.sizeClass })),
      );

  return {
    action: "draft_confirmation",
    reply: formatConfirmationMessage(
      gate.lines,
      totalPence,
      lang,
      orderSettings,
      chosen,
      sizeClass,
      parcels,
      liveStandardEstimate(await loadDispatchSchedule(supabase, businessId)),
      liveServiceEstimate(
        await loadDispatchSchedule(supabase, businessId),
        "next_day",
      ),
    ),
  };
}
