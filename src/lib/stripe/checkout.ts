import type Stripe from "stripe";

import {
  buildCheckoutShippingOptions,
  buildSingleCheckoutShippingOption,
  loadOrderPackResult,
  loadOrderSizeClass,
  parseShopDeliverySettings,
  settingsForPackResult,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import {
  deliveryQuote,
  parseDeliveryService,
  type DeliveryService,
} from "@/lib/orders/delivery-rates";
import { largestParcelSize } from "@/lib/orders/parcel-packing";
import {
  liveServiceEstimate,
  liveStandardEstimate,
  loadDispatchSchedule,
} from "@/lib/orders/delivery-estimate";
import { isMissingColumnError } from "@/lib/orders/delivery-options";
import {
  freeDeliveryCourierCostForPayout,
  sellerTransferPence,
} from "@/lib/orders/seller-payout";
import { resolveLang } from "@/lib/i18n";
import {
  applicationFeeForCheckout,
  getActivePricing,
} from "@/lib/pricing/config";
import { reservationExpiryUnix } from "@/lib/orders/reservations";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

function getAppBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return "http://localhost:3000";
}

export interface CheckoutLineItem {
  name: string;
  unitAmountPence: number;
  quantity: number;
}

/**
 * Create a hosted Stripe Checkout Session (destination charge).
 *
 * Uses Checkout — not a raw PaymentIntent — so we get a shareable URL
 * suitable for WhatsApp. Seller receives a fixed transfer_data.amount
 * (goods − platform fee − free-delivery courier). Copalla keeps the rest
 * (fee + buyer delivery). No application_fee_amount (Stripe forbids both).
 */
export async function createOrderCheckoutSession(params: {
  connectedAccountId: string;
  orderId: string;
  orderRef: string;
  lineItems: CheckoutLineItem[];
  expiresAtUnix?: number;
  /** Synced seller subscription status — trial fee rule from pricing_config. */
  subscriptionStatus?: string | null;
}): Promise<Stripe.Checkout.Session> {
  const base = getAppBaseUrl();
  const stripe = getStripe();
  const totalPence = params.lineItems.reduce(
    (sum, item) => sum + item.unitAmountPence * item.quantity,
    0,
  );

  const pricing = await getActivePricing();
  // Fee base = goods line items only (delivery is a Stripe shipping_option).
  const applicationFeePence = applicationFeeForCheckout({
    amountPence: totalPence,
    pricing,
    subscriptionStatus: params.subscriptionStatus,
  });

  const admin = createAdminClient();

  let lang = resolveLang(null);
  let shippingOptions:
    | ReturnType<typeof buildCheckoutShippingOptions>
    | undefined;
  let chosenMethod: DeliveryMethod | null = null;
  let collectOnly = false;
  let freeCourierDeduction = 0;

  {
    const contextSelect =
      "business_id, delivery_method, delivery_fee_pence, delivery_courier_cost_pence, customers(preferred_language), businesses(delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence)";
    let { data: orderContext, error: contextError } = await admin
      .from("orders")
      .select(
        "business_id, delivery_method, delivery_fee_pence, delivery_courier_cost_pence, delivery_service, customers(preferred_language), businesses(delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence, next_day_enabled)",
      )
      .eq("id", params.orderId)
      .maybeSingle();
    if (
      contextError &&
      (isMissingColumnError(contextError.message, "delivery_service") ||
        isMissingColumnError(contextError.message, "next_day_enabled"))
    ) {
      const retry = await admin
        .from("orders")
        .select(contextSelect)
        .eq("id", params.orderId)
        .maybeSingle();
      orderContext = retry.data as typeof orderContext;
      contextError = retry.error;
    }

    if (!contextError && orderContext) {
      const customerRaw = orderContext.customers as
        | { preferred_language?: string | null }
        | { preferred_language?: string | null }[]
        | null
        | undefined;
      const customer = Array.isArray(customerRaw)
        ? customerRaw[0]
        : customerRaw;
      lang = resolveLang(customer?.preferred_language);

      const businessRaw = orderContext.businesses as
        | {
            delivery_collect_enabled?: boolean | null;
            delivery_standard_enabled?: boolean | null;
            delivery_standard_pence?: number | null;
            delivery_free_threshold_pence?: number | null;
            next_day_enabled?: boolean | null;
          }
        | {
            delivery_collect_enabled?: boolean | null;
            delivery_standard_enabled?: boolean | null;
            delivery_standard_pence?: number | null;
            delivery_free_threshold_pence?: number | null;
            next_day_enabled?: boolean | null;
          }[]
        | null
        | undefined;
      const business = Array.isArray(businessRaw)
        ? businessRaw[0]
        : businessRaw;
      const shopSettings = parseShopDeliverySettings(business ?? {});
      const packed = await loadOrderPackResult(admin, params.orderId);
      const parcels = packed.ok ? packed.parcels : null;
      const settings = settingsForPackResult(shopSettings, packed);
      const sizeClass = parcels
        ? largestParcelSize(parcels)
        : await loadOrderSizeClass(admin, params.orderId);
      const schedule = await loadDispatchSchedule(
        admin,
        String(orderContext.business_id ?? ""),
      );
      const estimate = liveStandardEstimate(schedule);
      const nextDayEstimate = liveServiceEstimate(schedule, "next_day");
      const rawMethod =
        typeof orderContext.delivery_method === "string"
          ? orderContext.delivery_method.trim()
          : "";
      if (rawMethod === "collect" || rawMethod === "delivery") {
        chosenMethod = rawMethod;
      }
      const chosenService: DeliveryService =
        chosenMethod === "delivery"
          ? parseDeliveryService(
              (orderContext as { delivery_service?: unknown }).delivery_service,
            )
          : "standard";

      const storedCourier =
        typeof orderContext.delivery_courier_cost_pence === "number"
          ? Math.max(0, orderContext.delivery_courier_cost_pence)
          : 0;
      const storedBuyerFee =
        typeof orderContext.delivery_fee_pence === "number"
          ? Math.max(0, orderContext.delivery_fee_pence)
          : 0;
      const quote = deliveryQuote(
        parcels ?? sizeClass,
        totalPence,
        {
          deliveryEnabled: settings.deliveryEnabled,
          freeThresholdPence: settings.freeThresholdPence,
        },
        chosenService,
      );
      // Prefer stored courier (WhatsApp choice already recorded); else quote for storefront.
      const courierCostPence =
        storedCourier > 0 ? storedCourier : (quote?.courierCostPence ?? 0);
      const buyerFeeForPayout =
        chosenMethod != null
          ? storedBuyerFee
          : (quote?.buyerFeePence ?? 0);

      freeCourierDeduction = freeDeliveryCourierCostForPayout({
        method: chosenMethod,
        buyerDeliveryFeePence: buyerFeeForPayout,
        courierCostPence,
        goodsTotalPence: totalPence,
        deliveryEnabled: settings.deliveryEnabled,
        freeThresholdPence: settings.freeThresholdPence,
        service: chosenMethod === "delivery" ? chosenService : null,
      });

      if (chosenMethod) {
        const single = buildSingleCheckoutShippingOption({
          settings,
          goodsTotalPence: totalPence,
          method: chosenMethod,
          sizeClass,
          parcels,
          lang,
          service: chosenService,
          estimate:
            chosenService === "next_day" ? nextDayEstimate : estimate,
        });
        shippingOptions = single ? [single] : undefined;
        collectOnly = chosenMethod === "collect";
      } else {
        // Storefront / no pre-choice: offer all shop options (Step 30a).
        shippingOptions = buildCheckoutShippingOptions({
          settings,
          goodsTotalPence: totalPence,
          sizeClass,
          parcels,
          lang,
          estimate,
          nextDayEstimate,
        });
      }
    }
  }

  const transferAmount = sellerTransferPence({
    goodsTotalPence: totalPence,
    goodsFeePence: applicationFeePence,
    freeDeliveryCourierCostPence: freeCourierDeduction,
  });

  await admin
    .from("orders")
    .update({
      application_fee_pence: applicationFeePence > 0 ? applicationFeePence : 0,
      seller_transfer_pence: transferAmount,
      pricing_config_id: pricing.id,
    })
    .eq("id", params.orderId);

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    locale: lang === "fr" ? "fr" : "en",
    payment_method_types: ["card", "pay_by_bank"],
    line_items: params.lineItems.map((item) => ({
      price_data: {
        currency: "gbp",
        unit_amount: item.unitAmountPence,
        product_data: { name: item.name },
      },
      quantity: item.quantity,
    })),
    payment_intent_data: {
      // Fixed seller payout — platform keeps fee + delivery (no application_fee_amount).
      transfer_data: {
        destination: params.connectedAccountId,
        amount: transferAmount,
      },
      metadata: {
        order_id: params.orderId,
        order_ref: params.orderRef,
        pricing_config_id: pricing.id,
        seller_transfer_pence: String(transferAmount),
      },
    },
    metadata: {
      order_id: params.orderId,
      order_ref: params.orderRef,
      pricing_config_id: pricing.id,
    },
    // Collect-in-person: no address. Delivery / multi-option: keep GB address.
    ...(collectOnly
      ? {}
      : {
          shipping_address_collection: {
            allowed_countries: ["GB"] as const,
          },
        }),
    ...(shippingOptions ? { shipping_options: shippingOptions } : {}),
    success_url: `${base}/pay/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/pay/cancelled?order_ref=${encodeURIComponent(params.orderRef)}`,
    // Explicit 24h (Stripe's max / default). Callers pass the same unix
    // used for orders.reserved_until so the two clocks stay aligned.
    expires_at: params.expiresAtUnix ?? reservationExpiryUnix(),
  });

  return session;
}

export type ExpireCheckoutOutcome =
  | { outcome: "expired"; status: string }
  | { outcome: "already_expired"; status: string }
  | { outcome: "complete"; status: string }
  | { outcome: "missing" };

/**
 * Return the hosted Checkout URL when the session is still open.
 * Used by payment-chase reminders so we never send an already-expired link.
 */
export async function getOpenCheckoutUrl(
  sessionId: string,
): Promise<string | null> {
  const stripe = getStripe();
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.status === "open" && typeof session.url === "string") {
      return session.url;
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no such checkout session/i.test(message)) {
      return null;
    }
    throw error;
  }
}

/**
 * Expire an open Checkout Session so its payment link stops working.
 * No-ops when already expired; reports "complete" when the buyer already paid
 * so callers must not cancel a fulfilled order.
 */
export async function expireCheckoutSessionIfOpen(
  sessionId: string,
): Promise<ExpireCheckoutOutcome> {
  const stripe = getStripe();
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.status === "complete") {
      return { outcome: "complete", status: session.status };
    }
    if (session.status === "expired") {
      return { outcome: "already_expired", status: session.status };
    }
    if (session.status !== "open") {
      return {
        outcome: "already_expired",
        status: session.status ?? "unknown",
      };
    }
    const expired = await stripe.checkout.sessions.expire(sessionId);
    return { outcome: "expired", status: expired.status ?? "expired" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/no such checkout session/i.test(message)) {
      return { outcome: "missing" };
    }
    throw error;
  }
}
