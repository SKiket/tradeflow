/**
 * Copalla-set delivery rates by package size (Step 32a).
 * Buyer fee is what Checkout charges; courier cost is recorded for 32b payouts.
 */

import {
  PARCEL_MAX_GRAMS,
  SIZE_CLASS_CM,
} from "@/lib/shipping/parcel-dimensions";

export { PARCEL_MAX_GRAMS };

export type SizeClass = "letter" | "small" | "medium" | "large";

export const SIZE_CLASSES: readonly SizeClass[] = [
  "letter",
  "small",
  "medium",
  "large",
] as const;

/** Rank for "largest wins" — higher index is larger. */
const SIZE_RANK: Record<SizeClass, number> = {
  letter: 0,
  small: 1,
  medium: 2,
  large: 3,
};

export const DELIVERY_RATES: Record<
  SizeClass,
  { buyerFeePence: number; courierCostPence: number }
> = {
  letter: { buyerFeePence: 299, courierCostPence: 251 },
  small: { buyerFeePence: 449, courierCostPence: 285 },
  medium: { buyerFeePence: 749, courierCostPence: 585 },
  large: { buyerFeePence: 899, courierCostPence: 690 },
};

export type DeliveryService = "standard" | "next_day";

/** Placeholders based on one DPD test rate; tune with live carrier rates at go-live. */
export const NEXT_DAY_RATES: Record<
  SizeClass,
  { buyerFeePence: number; courierCostPence: number }
> = {
  letter: { buyerFeePence: 749, courierCostPence: 603 },
  small: { buyerFeePence: 749, courierCostPence: 603 },
  medium: { buyerFeePence: 949, courierCostPence: 780 },
  large: { buyerFeePence: 1199, courierCostPence: 950 },
};

export function parseDeliveryService(raw: unknown): DeliveryService {
  return raw === "next_day" ? "next_day" : "standard";
}

function sizeHint(size: SizeClass): string {
  const box = SIZE_CLASS_CM[size];
  return `≤ ${box.length}×${box.width}×${box.height}cm`;
}

/** Short dimension hints for the product form select. Same boxes as SIZE_CLASS_CM. */
export const SIZE_CLASS_HINTS: Record<SizeClass, string> = {
  letter: sizeHint("letter"),
  small: sizeHint("small"),
  medium: sizeHint("medium"),
  large: sizeHint("large"),
};

export const SIZE_CLASS_LABELS: Record<SizeClass, string> = {
  letter: "Letter",
  small: "Small",
  medium: "Medium",
  large: "Large",
};

/** Volume points per ITEM size. Tune with live carrier rates at go-live. */
export const VOLUME_POINTS: Record<SizeClass, number> = {
  letter: 1,
  small: 4,
  medium: 12,
  large: 30,
};

/** Volume points a PARCEL of this size can hold. Tune with live carrier rates at go-live. */
export const PARCEL_CAPACITY_POINTS: Record<SizeClass, number> = {
  letter: 2,
  small: 4,
  medium: 12,
  large: 30,
};

/** Typical item weight (g) when products.weight_grams is null. Tune with live carrier rates at go-live. */
export const DEFAULT_WEIGHT_GRAMS: Record<SizeClass, number> = {
  letter: 100,
  small: 500,
  medium: 2000,
  large: 6000,
};

export function parseSizeClass(raw: unknown): SizeClass {
  if (
    raw === "letter" ||
    raw === "small" ||
    raw === "medium" ||
    raw === "large"
  ) {
    return raw;
  }
  return "small";
}

/** Order size = largest item size_class. Empty → small. */
export function orderSizeClass(
  items: Array<{ size_class?: string | null }>,
): SizeClass {
  if (!items.length) return "small";
  let best: SizeClass = "letter";
  let bestRank = -1;
  for (const item of items) {
    const sc = parseSizeClass(item.size_class);
    const rank = SIZE_RANK[sc];
    if (rank > bestRank) {
      bestRank = rank;
      best = sc;
    }
  }
  return best;
}

export type DeliveryQuoteShop = {
  deliveryEnabled: boolean;
  /** null = never free; 0 = always free; else free when goods >= threshold. */
  freeThresholdPence: number | null;
};

export type DeliveryParcelQuote = { size: SizeClass };

function parcelsFromSizeOrList(
  sizeOrParcels: SizeClass | DeliveryParcelQuote[],
): DeliveryParcelQuote[] {
  if (Array.isArray(sizeOrParcels)) {
    return sizeOrParcels.map((parcel) => ({
      size: parseSizeClass(parcel.size),
    }));
  }
  return [{ size: parseSizeClass(sizeOrParcels) }];
}

/**
 * Quote delivery for packed parcels (or a single size class) under shop
 * free-threshold rules. Buyer fee and courier cost are the sum of parcel rates.
 * Returns null when delivery is disabled on the shop.
 * Free threshold zeroes buyerFeePence only — courierCostPence stays real.
 * A single SizeClass still works (wrapped as one parcel).
 */
export function deliveryQuote(
  sizeOrParcels: SizeClass | DeliveryParcelQuote[],
  subtotalPence: number,
  shop: DeliveryQuoteShop,
  service: DeliveryService = "standard",
): { buyerFeePence: number; courierCostPence: number } | null {
  if (!shop.deliveryEnabled) return null;
  const parcels = parcelsFromSizeOrList(sizeOrParcels);
  const rateTable = service === "next_day" ? NEXT_DAY_RATES : DELIVERY_RATES;
  let buyerFeePence = 0;
  let courierCostPence = 0;
  for (const parcel of parcels) {
    const rates = rateTable[parcel.size];
    buyerFeePence += rates.buyerFeePence;
    courierCostPence += rates.courierCostPence;
  }
  // Free-delivery threshold applies to Standard only.
  if (service !== "next_day") {
    const threshold = shop.freeThresholdPence;
    if (threshold === 0) {
      buyerFeePence = 0;
    } else if (threshold != null && subtotalPence >= threshold) {
      buyerFeePence = 0;
    }
  }
  return { buyerFeePence, courierCostPence };
}
