import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { t } from "@/lib/i18n";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  isMissingColumnError,
  loadOrderPackResult,
  loadOrderSizeClass,
  offersDeliveryChoice,
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  settingsForPackResult,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import { parseDeliveryService } from "@/lib/orders/delivery-rates";
import { largestParcelSize } from "@/lib/orders/parcel-packing";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  RESERVATION_HOURS,
  checkOrderStockAvailable,
  reservationExpiryDate,
  releaseOrderReservation,
  reserveOrderStock,
  sweepExpiredReservations,
} from "@/lib/orders/reservations";
import {
  createOrderCheckoutSession,
  expireCheckoutSessionIfOpen,
} from "@/lib/stripe/checkout";
import { canAcceptOrders } from "@/lib/stripe/billing-gate";
import { canTakeCardPayments } from "@/lib/stripe/connect-capabilities";
import { notifySellerOfPaymentsUnavailable } from "@/lib/support/notify-seller";

export type ConfirmDraftOutcome =
  | {
      action: "confirmed";
      orderId: string;
      orderRef: string;
      checkoutUrl: string;
      checkoutSessionId: string;
      outboundMessageId: string;
      usedAi: boolean;
    }
  | {
      action: "stock_unavailable";
      orderId: string;
      message: string;
      outboundMessageId: string;
    }
  | {
      action: "payments_unavailable";
      orderId: string;
      orderRef: string;
      message: string;
      outboundMessageId: string;
    }
  | {
      action: "error";
      error: string;
    };

export interface ConfirmDraftOrderParams {
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  orderId: string;
  usedAi: boolean;
  supabase: SupabaseClient;
}

async function cancelDraftOrder(
  supabase: SupabaseClient,
  orderId: string,
  businessId: string,
  fromStatus: string,
): Promise<void> {
  await supabase
    .from("orders")
    .update({ status: ORDER_STATUS.CANCELLED, reserved_until: null })
    .eq("id", orderId);
  await supabase
    .from("orders")
    .update({ stale_prompt_at: null, stale_prompt_parse: null })
    .eq("id", orderId);

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: businessId,
    from_status: fromStatus,
    to_status: ORDER_STATUS.CANCELLED,
  });
}

/**
 * Buyer affirmed a PENDING_CONFIRMATION draft: sweep expired holds, re-check
 * stock, reserve, create Stripe Checkout, send payment link.
 */
export async function confirmDraftOrder(
  params: ConfirmDraftOrderParams,
): Promise<ConfirmDraftOutcome> {
  const { supabase, businessId, orderId } = params;

  const { data: business, error: bizError } = await supabase
    .from("businesses")
    .select(
      "stripe_connected_account_id, stripe_charges_enabled, stripe_transfers_capability_active, stripe_subscription_status, closed_at, dispute_balance_hold, delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence, next_day_enabled",
    )
    .eq("id", businessId)
    .maybeSingle();
  let businessRow = business;
  let businessLoadError = bizError;
  if (
    businessLoadError &&
    isMissingColumnError(businessLoadError.message, "next_day_enabled")
  ) {
    const retry = await supabase
      .from("businesses")
      .select(
        "stripe_connected_account_id, stripe_charges_enabled, stripe_transfers_capability_active, stripe_subscription_status, closed_at, dispute_balance_hold, delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence",
      )
      .eq("id", businessId)
      .maybeSingle();
    businessRow = retry.data as typeof business;
    businessLoadError = retry.error;
  }

  if (businessLoadError || !businessRow?.stripe_connected_account_id) {
    return {
      action: "error",
      error: "Seller Stripe account is not configured",
    };
  }
  if (
    !canAcceptOrders({
      stripe_subscription_status:
        (businessRow.stripe_subscription_status as string | null) ?? null,
      closed_at: (businessRow.closed_at as string | null) ?? null,
      dispute_balance_hold:
        (businessRow.dispute_balance_hold as boolean | null) ?? false,
    })
  ) {
    return {
      action: "error",
      error: "This shop isn't currently taking new orders",
    };
  }

  const orderSelect =
    "id, order_ref, status, total_pence, delivery_method, delivery_fee_pence";
  let { data: order, error: orderError } = await supabase
    .from("orders")
    .select(`${orderSelect}, delivery_service`)
    .eq("id", orderId)
    .eq("business_id", businessId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
    .maybeSingle();
  if (
    orderError &&
    isMissingColumnError(orderError.message, "delivery_service")
  ) {
    const retry = await supabase
      .from("orders")
      .select(orderSelect)
      .eq("id", orderId)
      .eq("business_id", businessId)
      .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
      .maybeSingle();
    order = retry.data as typeof order;
    orderError = retry.error;
  }

  if (orderError || !order) {
    return { action: "error", error: "Draft order not found or already handled" };
  }

  const deliverySettings = parseShopDeliverySettings(businessRow ?? {});
  const rawMethod =
    typeof order.delivery_method === "string"
      ? order.delivery_method.trim()
      : "";
  const chosenMethod: DeliveryMethod | null =
    rawMethod === "collect" || rawMethod === "delivery" ? rawMethod : null;

  // Both options offered but no choice recorded — refuse confirmation.
  if (offersDeliveryChoice(deliverySettings) && !chosenMethod) {
    return {
      action: "error",
      error: "Delivery choice required before confirming",
    };
  }

  // Persist method + fee/size/courier at confirmation so the seller sees them before payment.
  if (chosenMethod) {
    const packed = await loadOrderPackResult(supabase, orderId);
    const parcels = packed.ok ? packed.parcels : null;
    const sizeClass = parcels
      ? largestParcelSize(parcels)
      : await loadOrderSizeClass(supabase, orderId);
    const fields = orderDeliveryPersistFields({
      settings: settingsForPackResult(deliverySettings, packed),
      goodsTotalPence: order.total_pence as number,
      sizeClass,
      method: chosenMethod,
      parcels,
      service: parseDeliveryService(
        (order as { delivery_service?: unknown }).delivery_service,
      ),
    });
    const confirmUpdate = {
      delivery_method: chosenMethod,
      delivery_fee_pence: fields.delivery_fee_pence,
      delivery_size_class: fields.delivery_size_class,
      delivery_courier_cost_pence: fields.delivery_courier_cost_pence,
      delivery_parcels: fields.delivery_parcels,
      delivery_service: fields.delivery_service,
    };
    let { error: confirmError } = await supabase
      .from("orders")
      .update(confirmUpdate)
      .eq("id", orderId);
    if (
      confirmError &&
      isMissingColumnError(confirmError.message, "delivery_service")
    ) {
      const { delivery_service: _svc, ...withoutService } = confirmUpdate;
      const retry = await supabase
        .from("orders")
        .update(withoutService)
        .eq("id", orderId);
      confirmError = retry.error;
    }
    if (
      confirmError &&
      isMissingColumnError(confirmError.message, "delivery_parcels")
    ) {
      const { delivery_parcels: _ignored, ...withoutParcels } = confirmUpdate;
      await supabase.from("orders").update(withoutParcels).eq("id", orderId);
    }
  }

  await sweepExpiredReservations(supabase, businessId);

  const lang = await getCustomerPreferredLanguage(supabase, params.customerId);

  // Card / destination-charge gate. Order stays PENDING_CONFIRMATION (not lost).
  if (
    !canTakeCardPayments({
      stripe_connected_account_id: businessRow.stripe_connected_account_id,
      stripe_charges_enabled: businessRow.stripe_charges_enabled,
      stripe_transfers_capability_active:
        businessRow.stripe_transfers_capability_active,
    })
  ) {
    const message = t("confirm.payments_unavailable", lang);
    const sent = await sendWhatsAppMessage({
      businessId,
      toPhoneE164: params.customerPhoneE164,
      text: message,
      threadId: params.threadId,
      customerId: params.customerId,
      supabase,
    });
    await notifySellerOfPaymentsUnavailable({
      businessId,
      orderRef: order.order_ref as string,
      supabase,
    }).catch((err) => {
      console.error(
        "[confirm] seller payments-unavailable notify failed",
        err instanceof Error ? err.message : String(err),
      );
    });
    return {
      action: "payments_unavailable",
      orderId: order.id as string,
      orderRef: order.order_ref as string,
      message,
      outboundMessageId: sent.messageId ?? "",
    };
  }

  const stock = await checkOrderStockAvailable(supabase, orderId);
  if (!stock.ok) {
    await cancelDraftOrder(
      supabase,
      orderId,
      businessId,
      ORDER_STATUS.PENDING_CONFIRMATION,
    );
    const message = t("confirm.stock_unavailable", lang);
    const sent = await sendWhatsAppMessage({
      businessId,
      toPhoneE164: params.customerPhoneE164,
      text: message,
      threadId: params.threadId,
      customerId: params.customerId,
      supabase,
    });
    return {
      action: "stock_unavailable",
      orderId,
      message,
      outboundMessageId: sent.messageId,
    };
  }

  const expiresAt = reservationExpiryDate();
  await reserveOrderStock(supabase, orderId, businessId, expiresAt);

  const { data: items, error: itemsError } = await supabase
    .from("order_items")
    .select(
      "quantity, unit_price_pence, product_variant_id, product_variants(label, products(name))",
    )
    .eq("order_id", orderId);

  if (itemsError || !items?.length) {
    return { action: "error", error: "Order has no line items" };
  }

  const lineItems = items.map((item) => {
    const raw = item.product_variants as unknown;
    const variant = (Array.isArray(raw) ? raw[0] : raw) as {
      label: string | null;
      products: { name: string } | { name: string }[] | null;
    } | null;
    const productRaw = variant?.products;
    const product = Array.isArray(productRaw) ? productRaw[0] : productRaw;
    const productName = product?.name ?? "Item";
    const label = variant?.label ? ` (${variant.label})` : "";
    return {
      name: `${productName}${label}`,
      unitAmountPence: item.unit_price_pence as number,
      quantity: item.quantity as number,
    };
  });

  let session;
  try {
    session = await createOrderCheckoutSession({
      connectedAccountId: businessRow.stripe_connected_account_id,
      orderId,
      orderRef: order.order_ref,
      lineItems,
      expiresAtUnix: Math.floor(expiresAt.getTime() / 1000),
      subscriptionStatus:
        (businessRow.stripe_subscription_status as string | null) ?? null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[orders] Checkout session creation failed", { orderId, message });
    await releaseFailedReservation(supabase, orderId, businessId);
    return { action: "error", error: `Checkout creation failed: ${message}` };
  }

  if (!session.url) {
    await releaseFailedReservation(supabase, orderId, businessId);
    return { action: "error", error: "Checkout session has no URL" };
  }

  await supabase
    .from("orders")
    .update({ stripe_checkout_session_id: session.id })
    .eq("id", orderId);

  const paymentMessage = t("confirm.payment_link", lang, {
    url: session.url,
    hours: RESERVATION_HOURS,
  });
  const sent = await sendWhatsAppMessage({
    businessId,
    toPhoneE164: params.customerPhoneE164,
    text: paymentMessage,
    threadId: params.threadId,
    customerId: params.customerId,
    supabase,
    templateLanguage: lang,
  });

  console.info("[orders] Payment link sent", {
    orderId,
    orderRef: order.order_ref,
    checkoutSessionId: session.id,
    usedAi: params.usedAi,
  });

  return {
    action: "confirmed",
    orderId,
    orderRef: order.order_ref,
    checkoutUrl: session.url,
    checkoutSessionId: session.id,
    outboundMessageId: sent.messageId,
    usedAi: params.usedAi,
  };
}

async function releaseFailedReservation(
  supabase: SupabaseClient,
  orderId: string,
  businessId: string,
): Promise<void> {
  const { data: items } = await supabase
    .from("order_items")
    .select("quantity, product_variant_id")
    .eq("order_id", orderId);

  for (const item of items ?? []) {
    const { data: variant } = await supabase
      .from("product_variants")
      .select("id, reserved_quantity, track_inventory")
      .eq("id", item.product_variant_id)
      .maybeSingle();
    if (!variant?.track_inventory) continue;
    await supabase
      .from("product_variants")
      .update({
        reserved_quantity: Math.max(
          0,
          (variant.reserved_quantity ?? 0) - item.quantity,
        ),
      })
      .eq("id", variant.id);
  }

  await supabase
    .from("orders")
    .update({ status: ORDER_STATUS.CANCELLED, reserved_until: null })
    .eq("id", orderId);

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: businessId,
    from_status: ORDER_STATUS.AWAITING_PAYMENT,
    to_status: ORDER_STATUS.CANCELLED,
  });
}

export type CancelDraftOutcome = {
  action: "cancelled";
  orderId: string;
  outboundMessageId: string;
};

/** Buyer declined a PENDING_CONFIRMATION draft — cancel without reserving. */
export async function cancelPendingDraft(
  supabase: SupabaseClient,
  params: {
    businessId: string;
    customerId: string;
    customerPhoneE164: string;
    threadId: string;
    orderId: string;
  },
): Promise<CancelDraftOutcome> {
  await supabase
    .from("orders")
    .update({ status: ORDER_STATUS.CANCELLED })
    .eq("id", params.orderId);
  await supabase
    .from("orders")
    .update({ stale_prompt_at: null, stale_prompt_parse: null })
    .eq("id", params.orderId);

  await supabase.from("order_status_history").insert({
    order_id: params.orderId,
    business_id: params.businessId,
    from_status: ORDER_STATUS.PENDING_CONFIRMATION,
    to_status: ORDER_STATUS.CANCELLED,
  });

  const lang = await getCustomerPreferredLanguage(supabase, params.customerId);
  const sent = await sendWhatsAppMessage({
    businessId: params.businessId,
    toPhoneE164: params.customerPhoneE164,
    text: t("confirm.draft_cancelled", lang),
    threadId: params.threadId,
    customerId: params.customerId,
    supabase,
    templateLanguage: lang,
  });

  return {
    action: "cancelled",
    orderId: params.orderId,
    outboundMessageId: sent.messageId,
  };
}

/** Find the open PENDING_CONFIRMATION draft on a thread, if any. */
export async function findPendingDraftForThread(
  supabase: SupabaseClient,
  businessId: string,
  threadId: string,
): Promise<{
  id: string;
  order_ref: string;
  total_pence: number;
  delivery_method: string | null;
} | null> {
  const { data, error } = await supabase
    .from("orders")
    .select("id, order_ref, total_pence, delivery_method")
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
    delivery_method: (data.delivery_method as string | null) ?? null,
  };
}

/** Find the open AWAITING_PAYMENT order on a thread, if any. */
export async function findAwaitingPaymentForThread(
  supabase: SupabaseClient,
  businessId: string,
  threadId: string,
): Promise<{
  id: string;
  order_ref: string;
  stripe_checkout_session_id: string | null;
} | null> {
  const { data, error } = await supabase
    .from("orders")
    .select("id, order_ref, stripe_checkout_session_id")
    .eq("business_id", businessId)
    .eq("thread_id", threadId)
    .eq("status", ORDER_STATUS.AWAITING_PAYMENT)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    throw new Error(`Awaiting-payment lookup failed: ${error.message}`);
  }
  return data;
}

/** @deprecated Prefer t("confirm.awaiting_payment_cancelled", lang) — kept for English default. */
export const BUYER_CANCELLED_AWAITING_PAYMENT_MESSAGE = t(
  "confirm.awaiting_payment_cancelled",
  "en",
);

/** @deprecated Prefer t("confirm.payment_auto_cancelled", lang) — kept for English default. */
export const PAYMENT_CHASE_AUTO_CANCEL_MESSAGE = t(
  "confirm.payment_auto_cancelled",
  "en",
);

export type CancelAwaitingPaymentOutcome =
  | {
      action: "cancelled";
      orderId: string;
      checkoutSessionId: string | null;
      checkoutExpireOutcome: string;
      /** False when another caller already cancelled (safe no-op). */
      performed: boolean;
      outboundMessageId?: string;
    }
  | {
      action: "error";
      error: string;
    };

/**
 * Cancel (or supersede) an AWAITING_PAYMENT order: expire the Checkout
 * Session if still open, release the stock hold, set CANCELLED. Does not
 * touch PAID-or-later orders. Used by the buyer-cancel path and by the
 * payment-chase auto-cancel cron — do not duplicate this logic elsewhere.
 */
export async function cancelAwaitingPaymentOrder(params: {
  supabase: SupabaseClient;
  businessId: string;
  orderId: string;
  notifyBuyer?: boolean;
  customerId?: string;
  customerPhoneE164?: string;
  threadId?: string;
  /** Override the buyer WhatsApp copy (payment-chase uses a timeout notice). */
  buyerMessage?: string;
  /** Outside-window template (e.g. payment-chase auto-cancel). */
  template?: { key: string; variables: Record<string, string> };
}): Promise<CancelAwaitingPaymentOutcome> {
  const { supabase, businessId, orderId } = params;

  const { data: order, error } = await supabase
    .from("orders")
    .select("id, status, stripe_checkout_session_id")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    return { action: "error", error: error.message };
  }
  if (!order) {
    return { action: "error", error: "Order not found" };
  }
  if (order.status === ORDER_STATUS.CANCELLED) {
    return {
      action: "cancelled",
      orderId,
      checkoutSessionId: order.stripe_checkout_session_id,
      checkoutExpireOutcome: "already_cancelled",
      performed: false,
    };
  }
  // EXPIRED is allowed: checkout.session.expired may have already released
  // the hold (Stripe's 24h backstop). Chase then upgrades EXPIRED → CANCELLED.
  if (
    order.status !== ORDER_STATUS.AWAITING_PAYMENT &&
    order.status !== ORDER_STATUS.EXPIRED
  ) {
    return {
      action: "error",
      error: `Order is ${order.status}, not AWAITING_PAYMENT`,
    };
  }

  const checkoutSessionId = order.stripe_checkout_session_id;
  let checkoutExpireOutcome = "no_session";

  if (checkoutSessionId) {
    const expired = await expireCheckoutSessionIfOpen(checkoutSessionId);
    checkoutExpireOutcome = expired.outcome;
    if (expired.outcome === "complete") {
      return {
        action: "error",
        error: "Payment already completed — cannot cancel pre-payment",
      };
    }
  }

  // Webhook for checkout.session.expired may already have set EXPIRED.
  const { data: current } = await supabase
    .from("orders")
    .select("status")
    .eq("id", orderId)
    .maybeSingle();

  let performed = false;

  if (current?.status === ORDER_STATUS.AWAITING_PAYMENT) {
    performed = await releaseOrderReservation(
      supabase,
      orderId,
      ORDER_STATUS.CANCELLED,
    );
  } else if (current?.status === ORDER_STATUS.EXPIRED) {
    const { data: claimedExpired } = await supabase
      .from("orders")
      .update({ status: ORDER_STATUS.CANCELLED, reserved_until: null })
      .eq("id", orderId)
      .eq("status", ORDER_STATUS.EXPIRED)
      .select("id")
      .maybeSingle();
    if (claimedExpired) {
      await supabase.from("order_status_history").insert({
        order_id: orderId,
        business_id: businessId,
        from_status: ORDER_STATUS.EXPIRED,
        to_status: ORDER_STATUS.CANCELLED,
      });
      performed = true;
    }
  } else if (
    current?.status === ORDER_STATUS.PAID ||
    current?.status === ORDER_STATUS.DISPATCHED ||
    current?.status === ORDER_STATUS.DELIVERED ||
    current?.status === ORDER_STATUS.RETURN_REQUESTED ||
    current?.status === ORDER_STATUS.RETURN_APPROVED ||
    current?.status === ORDER_STATUS.RETURN_DECLINED ||
    current?.status === ORDER_STATUS.RETURNED ||
    current?.status === ORDER_STATUS.REFUND_PENDING ||
    current?.status === ORDER_STATUS.REFUNDED ||
    current?.status === ORDER_STATUS.PARTIALLY_REFUNDED
  ) {
    return {
      action: "error",
      error: `Order is ${current.status}, not cancellable in the pre-payment window`,
    };
  }

  let outboundMessageId: string | undefined;
  if (
    performed &&
    params.notifyBuyer &&
    params.customerPhoneE164 &&
    params.customerId
  ) {
    try {
      const lang = await getCustomerPreferredLanguage(supabase, params.customerId);
      const sent = await sendWhatsAppMessage({
        businessId,
        toPhoneE164: params.customerPhoneE164,
        text:
          params.buyerMessage ??
          t("confirm.awaiting_payment_cancelled", lang),
        threadId: params.threadId,
        customerId: params.customerId,
        supabase,
        template: params.template,
      });
      outboundMessageId = sent.messageId;
    } catch (notifyError) {
      const message =
        notifyError instanceof Error ? notifyError.message : String(notifyError);
      console.error("[orders] AWAITING_PAYMENT cancelled but buyer notify failed", {
        orderId,
        error: message,
      });
    }
  }

  console.info("[orders] AWAITING_PAYMENT cancelled", {
    orderId,
    checkoutSessionId,
    checkoutExpireOutcome,
    performed,
    notifiedBuyer: Boolean(outboundMessageId),
  });

  return {
    action: "cancelled",
    orderId,
    checkoutSessionId,
    checkoutExpireOutcome,
    performed,
    ...(outboundMessageId ? { outboundMessageId } : {}),
  };
}
