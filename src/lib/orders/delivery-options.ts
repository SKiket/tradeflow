import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import { t, resolveLang, type SupportedLang } from "@/lib/i18n";
import { unwrapRelation } from "@/lib/orders/display";
import {
  deliveryQuote,
  orderSizeClass,
  parseSizeClass,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import {
  largestParcelSize,
  packParcels,
  parcelsForStorage,
  type PackedParcel,
  type PackItem,
  type PackResult,
} from "@/lib/orders/parcel-packing";
import {
  estimateWindowLabel,
  type DeliveryEstimate,
} from "@/lib/orders/delivery-estimate";

export type DeliveryQuoteInput = SizeClass | PackedParcel[] | null | undefined;

function quoteInputFrom(
  sizeClass?: SizeClass,
  parcels?: PackedParcel[] | null,
): SizeClass | PackedParcel[] {
  if (parcels && parcels.length > 0) return parcels;
  return parseSizeClass(sizeClass ?? "small");
}

export type ShopDeliverySettings = {
  collectEnabled: boolean;
  deliveryEnabled: boolean;
  /**
   * Legacy seller-set price — unused for quotes (Step 32a). Kept on the
   * parse shape so older rows / selects still type-check.
   */
  deliveryStandardPence: number;
  /**
   * null = never free; 0 = always free; otherwise free when goods >= threshold.
   */
  freeThresholdPence: number | null;
};

export type DeliveryMethod = "collect" | "delivery";

export function parseShopDeliverySettings(row: {
  delivery_collect_enabled?: boolean | null;
  delivery_standard_enabled?: boolean | null;
  delivery_standard_pence?: number | null;
  delivery_free_threshold_pence?: number | null;
}): ShopDeliverySettings {
  return {
    collectEnabled: row.delivery_collect_enabled !== false,
    deliveryEnabled: row.delivery_standard_enabled !== false,
    deliveryStandardPence: Math.max(
      0,
      Math.floor(row.delivery_standard_pence ?? 0),
    ),
    freeThresholdPence:
      row.delivery_free_threshold_pence === null ||
      row.delivery_free_threshold_pence === undefined
        ? null
        : Math.max(0, Math.floor(row.delivery_free_threshold_pence)),
  };
}

type ProductJoin = {
  size_class?: string | null;
  weight_grams?: number | null;
};

async function loadOrderPackItems(
  supabase: SupabaseClient,
  orderId: string,
): Promise<PackItem[]> {
  const withWeight = await supabase
    .from("order_items")
    .select("quantity, product_variants(products(size_class, weight_grams))")
    .eq("order_id", orderId);
  const rows = withWeight.error
    ? (
        await supabase
          .from("order_items")
          .select("quantity, product_variants(products(size_class))")
          .eq("order_id", orderId)
      ).data
    : withWeight.data;

  return (rows ?? []).map((row) => {
    const variant = unwrapRelation(
      row.product_variants as
        | { products?: ProductJoin | ProductJoin[] | null }
        | { products?: ProductJoin | ProductJoin[] | null }[]
        | null,
    );
    const product = unwrapRelation(variant?.products ?? null);
    return {
      sizeClass: product?.size_class ?? null,
      weightGrams: product?.weight_grams ?? null,
      quantity: typeof row.quantity === "number" ? row.quantity : 1,
    };
  });
}

/** Pack an order's line items into parcels (size + weight). */
export async function loadOrderPackResult(
  supabase: SupabaseClient,
  orderId: string,
): Promise<PackResult> {
  return packParcels(await loadOrderPackItems(supabase, orderId));
}

/** Largest packed parcel size, or largest item size if packing fails. */
export async function loadOrderSizeClass(
  supabase: SupabaseClient,
  orderId: string,
): Promise<SizeClass> {
  const packed = await loadOrderPackResult(supabase, orderId);
  if (packed.ok && packed.parcels.length) {
    return largestParcelSize(packed.parcels);
  }
  const items = await loadOrderPackItems(supabase, orderId);
  return orderSizeClass(items.map((item) => ({ size_class: item.sizeClass })));
}

/** Buyer delivery charge for a goods total + size/parcels (0 when free / disabled). */
export function deliveryChargePence(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
  sizeClass: SizeClass = "small",
  parcels?: PackedParcel[] | null,
): number {
  const quote = deliveryQuote(
    quoteInputFrom(sizeClass, parcels),
    goodsTotalPence,
    {
      deliveryEnabled: settings.deliveryEnabled,
      freeThresholdPence: settings.freeThresholdPence,
    },
  );
  return quote?.buyerFeePence ?? 0;
}

export function isDeliveryFree(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
): boolean {
  if (!settings.deliveryEnabled) return false;
  const threshold = settings.freeThresholdPence;
  if (threshold === 0) return true;
  if (threshold != null && goodsTotalPence >= threshold) return true;
  return false;
}

/**
 * Stripe Checkout shipping_options from shop settings + order size.
 * Returns undefined when both options are off (caller omits the field).
 */
export function deliveryParcelCount(
  parcels?: PackedParcel[] | null,
): number {
  return parcels && parcels.length > 0 ? parcels.length : 1;
}

export function deliveryShippingName(
  lang: string | null | undefined,
  parcelCount: number,
  free: boolean,
  estimate?: Pick<DeliveryEstimate, "from" | "to"> | null,
): string {
  const window = estimate ? estimateWindowLabel(estimate, lang) : "";
  if (free) {
    return window
      ? t("checkout.shipping_free_delivery_estimate", lang, { window })
      : t("checkout.shipping_free_delivery", lang);
  }
  if (parcelCount > 1) {
    return window
      ? t("checkout.shipping_delivery_parcels_estimate", lang, {
          count: parcelCount,
          window,
        })
      : t("checkout.shipping_delivery_parcels", lang, {
          count: parcelCount,
        });
  }
  return window
    ? t("checkout.shipping_delivery_estimate", lang, { window })
    : t("checkout.shipping_delivery", lang);
}

export function buildCheckoutShippingOptions(params: {
  settings: ShopDeliverySettings;
  goodsTotalPence: number;
  sizeClass?: SizeClass;
  parcels?: PackedParcel[] | null;
  lang?: string | null;
  estimate?: Pick<DeliveryEstimate, "from" | "to"> | null;
}): Stripe.Checkout.SessionCreateParams.ShippingOption[] | undefined {
  const lang = resolveLang(params.lang);
  const options: Stripe.Checkout.SessionCreateParams.ShippingOption[] = [];
  const { settings, goodsTotalPence } = params;
  const sizeClass = parseSizeClass(params.sizeClass ?? "small");
  const parcels = params.parcels ?? null;
  const parcelCount = deliveryParcelCount(parcels);

  if (settings.collectEnabled) {
    options.push({
      shipping_rate_data: {
        type: "fixed_amount",
        fixed_amount: { amount: 0, currency: "gbp" },
        display_name: t("checkout.shipping_collect", lang),
        metadata: { delivery_method: "collect" },
      },
    });
  }

  if (settings.deliveryEnabled) {
    const free = isDeliveryFree(settings, goodsTotalPence);
    const amount = free
      ? 0
      : deliveryChargePence(settings, goodsTotalPence, sizeClass, parcels);
    options.push({
      shipping_rate_data: {
        type: "fixed_amount",
        fixed_amount: { amount, currency: "gbp" },
        display_name: deliveryShippingName(
          lang,
          parcelCount,
          free,
          params.estimate,
        ),
        metadata: { delivery_method: "delivery" },
      },
    });
  }

  return options.length > 0 ? options : undefined;
}

export function deliveryMethodLabel(
  method: string | null | undefined,
  lang: SupportedLang | string = "en",
): string {
  if (method === "collect") return t("checkout.shipping_collect", lang);
  if (method === "delivery") return t("checkout.shipping_delivery", lang);
  return "—";
}

/** True when the shop offers both collect and delivery. */
export function offersBothDeliveryOptions(
  settings: ShopDeliverySettings,
): boolean {
  return settings.collectEnabled && settings.deliveryEnabled;
}

/** True when the shop offers neither collect nor delivery. */
export function offersNoDeliveryOptions(
  settings: ShopDeliverySettings,
): boolean {
  return !settings.collectEnabled && !settings.deliveryEnabled;
}

/** too_heavy orders cannot be delivered — collect only when the shop allows it. */
export function settingsForPackResult(
  settings: ShopDeliverySettings,
  packed: PackResult,
): ShopDeliverySettings {
  if (packed.ok) return settings;
  return { ...settings, deliveryEnabled: false };
}

/** Fee for a chosen method (0 for collect or free delivery). */
export function feeForDeliveryMethod(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
  method: DeliveryMethod,
  sizeClass: SizeClass = "small",
  parcels?: PackedParcel[] | null,
): number {
  if (method === "collect") return 0;
  return deliveryChargePence(settings, goodsTotalPence, sizeClass, parcels);
}

/**
 * Fields to persist on an order for a chosen (or pending) delivery method.
 * Collect / unset → fee 0, size null, courier 0.
 * Delivery → buyer fee + size + real courier cost (even when buyer fee is free).
 */
export function orderDeliveryPersistFields(params: {
  settings: ShopDeliverySettings;
  goodsTotalPence: number;
  sizeClass: SizeClass;
  method: DeliveryMethod | null;
  parcels?: PackedParcel[] | null;
}): {
  delivery_fee_pence: number;
  delivery_size_class: SizeClass | null;
  delivery_courier_cost_pence: number;
  delivery_parcels: Array<{
    size: SizeClass;
    weightGrams: number;
    units: number;
  }> | null;
} {
  if (params.method !== "delivery") {
    return {
      delivery_fee_pence: 0,
      delivery_size_class: null,
      delivery_courier_cost_pence: 0,
      delivery_parcels: null,
    };
  }
  const parcels = params.parcels && params.parcels.length ? params.parcels : null;
  const quote = deliveryQuote(
    quoteInputFrom(params.sizeClass, parcels),
    params.goodsTotalPence,
    {
      deliveryEnabled: params.settings.deliveryEnabled,
      freeThresholdPence: params.settings.freeThresholdPence,
    },
  );
  if (!quote) {
    return {
      delivery_fee_pence: 0,
      delivery_size_class: null,
      delivery_courier_cost_pence: 0,
      delivery_parcels: null,
    };
  }
  return {
    delivery_fee_pence: quote.buyerFeePence,
    delivery_size_class: parcels
      ? largestParcelSize(parcels)
      : parseSizeClass(params.sizeClass),
    delivery_courier_cost_pence: quote.courierCostPence,
    delivery_parcels: parcels ? parcelsForStorage(parcels) : null,
  };
}

export function isMissingColumnError(
  message: string | undefined,
  column: string,
): boolean {
  return Boolean(message && new RegExp(column, "i").test(message));
}

/**
 * Build a single shipping_option for a pre-chosen method.
 * Returns undefined when the method is not available on the shop.
 */
export function buildSingleCheckoutShippingOption(params: {
  settings: ShopDeliverySettings;
  goodsTotalPence: number;
  method: DeliveryMethod;
  sizeClass?: SizeClass;
  parcels?: PackedParcel[] | null;
  lang?: string | null;
  estimate?: Pick<DeliveryEstimate, "from" | "to"> | null;
}): Stripe.Checkout.SessionCreateParams.ShippingOption | undefined {
  const all = buildCheckoutShippingOptions({
    settings: params.settings,
    goodsTotalPence: params.goodsTotalPence,
    sizeClass: params.sizeClass,
    parcels: params.parcels,
    lang: params.lang,
    estimate: params.estimate,
  });
  if (!all) return undefined;
  return all.find(
    (opt) =>
      opt.shipping_rate_data &&
      "metadata" in opt.shipping_rate_data &&
      opt.shipping_rate_data.metadata?.delivery_method === params.method,
  );
}

function formatPounds(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** Buyer-facing delivery line for a known method (or priced delivery option). */
export function formatDeliveryLine(params: {
  settings: ShopDeliverySettings;
  goodsTotalPence: number;
  method: DeliveryMethod | null;
  sizeClass?: SizeClass;
  parcels?: PackedParcel[] | null;
  lang?: string | null;
  estimate?: Pick<DeliveryEstimate, "from" | "to"> | null;
}): string | null {
  const lang = resolveLang(params.lang);
  const { settings, goodsTotalPence, method } = params;
  const sizeClass = parseSizeClass(params.sizeClass ?? "small");
  const parcels = params.parcels ?? null;
  const parcelCount = deliveryParcelCount(parcels);

  if (method === "collect") {
    return t("draft.delivery_line_collect", lang);
  }
  if (method === "delivery" || (method == null && settings.deliveryEnabled)) {
    const window =
      method === "delivery" && params.estimate
        ? estimateWindowLabel(params.estimate, lang)
        : "";
    if (isDeliveryFree(settings, goodsTotalPence)) {
      return window
        ? t("draft.delivery_line_free_estimate", lang, { window })
        : t("draft.delivery_line_free", lang);
    }
    const amount = formatPounds(
      deliveryChargePence(settings, goodsTotalPence, sizeClass, parcels),
    );
    if (parcelCount > 1) {
      return window
        ? t("draft.delivery_line_paid_parcels_estimate", lang, {
            count: parcelCount,
            amount,
            window,
          })
        : t("draft.delivery_line_paid_parcels", lang, {
            count: parcelCount,
            amount,
          });
    }
    return window
      ? t("draft.delivery_line_paid_estimate", lang, { amount, window })
      : t("draft.delivery_line_paid", lang, { amount });
  }
  if (method == null && settings.collectEnabled && !settings.deliveryEnabled) {
    return t("draft.delivery_line_collect", lang);
  }
  return null;
}

/**
 * Amount still needed to reach free delivery, or null when not applicable.
 * Skipped when gap is 0 or no threshold / delivery disabled.
 */
export function freeDeliveryGapPence(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
): number | null {
  if (!settings.deliveryEnabled) return null;
  const threshold = settings.freeThresholdPence;
  if (threshold == null || threshold <= 0) return null;
  if (goodsTotalPence >= threshold) return null;
  return threshold - goodsTotalPence;
}

/**
 * Deterministic parse of a buyer reply into collect | delivery.
 * Accepts "1"/"2" and obvious EN/FR words. Returns null if unclear.
 * Never guesses.
 */
export function detectDeliveryMethodReply(
  text: string,
): DeliveryMethod | null {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/^[\s.,!?]+|[\s.,!?]+$/g, "")
    .replace(/\s+/g, " ");
  if (!normalized) return null;

  if (
    normalized === "1" ||
    normalized === "collect" ||
    normalized === "collection" ||
    normalized === "pick up" ||
    normalized === "pickup" ||
    normalized === "pick-up" ||
    normalized === "retrait" ||
    normalized === "retirer" ||
    normalized === "récupérer" ||
    normalized === "recuperer"
  ) {
    return "collect";
  }

  if (
    normalized === "2" ||
    normalized === "delivery" ||
    normalized === "deliver" ||
    normalized === "post" ||
    normalized === "livraison" ||
    normalized === "livrer"
  ) {
    return "delivery";
  }

  return null;
}

/**
 * Read the buyer's chosen shipping option from a completed Checkout Session.
 */
export function deliveryChoiceFromCheckoutSession(session: {
  shipping_cost?: {
    amount_total?: number | null;
    shipping_rate?:
      | string
      | {
          metadata?: Stripe.Metadata | null;
          display_name?: string | null;
        }
      | null;
  } | null;
}): { method: DeliveryMethod | null; feePence: number } {
  const cost = session.shipping_cost;
  if (!cost) {
    return { method: null, feePence: 0 };
  }
  const feePence =
    typeof cost.amount_total === "number" && Number.isFinite(cost.amount_total)
      ? Math.max(0, Math.floor(cost.amount_total))
      : 0;

  const rate = cost.shipping_rate;
  if (rate && typeof rate === "object") {
    const raw = rate.metadata?.delivery_method?.trim().toLowerCase();
    if (raw === "collect" || raw === "delivery") {
      return { method: raw, feePence };
    }
    const name = (rate.display_name ?? "").toLowerCase();
    if (name.includes("collect") || name.includes("retrait")) {
      return { method: "collect", feePence };
    }
    if (name.includes("delivery") || name.includes("livraison")) {
      return { method: "delivery", feePence };
    }
  }

  return { method: null, feePence };
}
