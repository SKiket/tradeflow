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
