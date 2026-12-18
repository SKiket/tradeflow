import type Stripe from "stripe";

import { t, resolveLang, type SupportedLang } from "@/lib/i18n";

export type ShopDeliverySettings = {
  collectEnabled: boolean;
  deliveryEnabled: boolean;
  /** Standard delivery price in pence (0–10000). */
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

/** Delivery charge for a goods total under shop settings (0 when free / disabled). */
export function deliveryChargePence(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
): number {
  if (!settings.deliveryEnabled) return 0;
  const threshold = settings.freeThresholdPence;
  if (threshold === 0) return 0;
  if (threshold != null && goodsTotalPence >= threshold) return 0;
  return settings.deliveryStandardPence;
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
 * Stripe Checkout shipping_options from shop settings.
 * Returns undefined when both options are off (caller omits the field).
 */
export function buildCheckoutShippingOptions(params: {
  settings: ShopDeliverySettings;
  goodsTotalPence: number;
  lang?: string | null;
}): Stripe.Checkout.SessionCreateParams.ShippingOption[] | undefined {
  const lang = resolveLang(params.lang);
  const options: Stripe.Checkout.SessionCreateParams.ShippingOption[] = [];
  const { settings, goodsTotalPence } = params;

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
      : deliveryChargePence(settings, goodsTotalPence);
    options.push({
      shipping_rate_data: {
        type: "fixed_amount",
        fixed_amount: { amount, currency: "gbp" },
        display_name: free
          ? t("checkout.shipping_free_delivery", lang)
          : t("checkout.shipping_delivery", lang),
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

/** Fee for a chosen method (0 for collect or free delivery). */
export function feeForDeliveryMethod(
  settings: ShopDeliverySettings,
  goodsTotalPence: number,
  method: DeliveryMethod,
): number {
  if (method === "collect") return 0;
  return deliveryChargePence(settings, goodsTotalPence);
}

/**
 * Build a single shipping_option for a pre-chosen method.
 * Returns undefined when the method is not available on the shop.
 */
export function buildSingleCheckoutShippingOption(params: {
  settings: ShopDeliverySettings;
  goodsTotalPence: number;
  method: DeliveryMethod;
  lang?: string | null;
}): Stripe.Checkout.SessionCreateParams.ShippingOption | undefined {
  const all = buildCheckoutShippingOptions({
    settings: params.settings,
    goodsTotalPence: params.goodsTotalPence,
    lang: params.lang,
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
  lang?: string | null;
}): string | null {
  const lang = resolveLang(params.lang);
  const { settings, goodsTotalPence, method } = params;

  if (method === "collect") {
    return t("draft.delivery_line_collect", lang);
  }
  if (method === "delivery" || (method == null && settings.deliveryEnabled)) {
    if (isDeliveryFree(settings, goodsTotalPence)) {
      return t("draft.delivery_line_free", lang);
    }
    return t("draft.delivery_line_paid", lang, {
      amount: formatPounds(deliveryChargePence(settings, goodsTotalPence)),
    });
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
