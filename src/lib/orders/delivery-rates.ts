/**
 * Copalla-set delivery rates by package size (Step 32a).
 * Buyer fee is what Checkout charges; courier cost is recorded for 32b payouts.
 */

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

/** Short dimension hints for the product form select. */
export const SIZE_CLASS_HINTS: Record<SizeClass, string> = {
  letter: "≤ 24×16×2cm",
  small: "≤ 20×15×10cm",
  medium: "≤ 30×20×15cm",
  large: "≤ 45×35×20cm",
};

export const SIZE_CLASS_LABELS: Record<SizeClass, string> = {
  letter: "Letter",
  small: "Small",
  medium: "Medium",
  large: "Large",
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

/**
 * Quote delivery for a size class under shop free-threshold rules.
 * Returns null when delivery is disabled on the shop.
 * Free threshold zeroes buyerFeePence only — courierCostPence stays real.
 */
export function deliveryQuote(
  sizeClass: SizeClass,
  subtotalPence: number,
  shop: DeliveryQuoteShop,
): { buyerFeePence: number; courierCostPence: number } | null {
  if (!shop.deliveryEnabled) return null;
  const rates = DELIVERY_RATES[parseSizeClass(sizeClass)];
  const courierCostPence = rates.courierCostPence;
  let buyerFeePence = rates.buyerFeePence;
  const threshold = shop.freeThresholdPence;
  if (threshold === 0) {
    buyerFeePence = 0;
  } else if (threshold != null && subtotalPence >= threshold) {
    buyerFeePence = 0;
  }
  return { buyerFeePence, courierCostPence };
}
