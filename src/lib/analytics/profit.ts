import { lineProfit } from "@/lib/profit/line-profit";
import type { LineItemRow, PaidOrderFact } from "@/lib/analytics/paid-orders";
import {
  currentWindow,
  inWindow,
  percentChange,
  previousWindow,
  type AnalyticsRange,
} from "@/lib/analytics/ranges";

export type ProductProfitRow = {
  productId: string | null;
  name: string;
  /** null when this product has no costed sales in the period. */
  profitPence: number | null;
  marginPercent: number | null;
  costedRevenuePence: number;
};

export type PeriodProfit = {
  /**
   * null when no line in the period has a cost snapshot.
   * Fully refunded costed lines contribute 0, which is real data, not missing data.
   */
  profitPence: number | null;
  marginPercent: number | null;
  costedRevenuePence: number;
  allLineRevenuePence: number;
  coveragePercent: number;
  uncostedQuantity: number;
  costedLineCount: number;
  products: ProductProfitRow[];
};

export type LiveProfit = {
  current: PeriodProfit;
  previous: PeriodProfit;
  profitChange: number | null;
};

function productKey(item: LineItemRow): string {
  return item.productId ?? `name:${item.productName}`;
}

/**
 * Same refund ratio Analytics already uses for revenue: net / total.
 * total_pence is goods only (delivery lives in delivery_fee_pence), and
 * profit uses line goods revenue, so a delivery fee never enters this maths.
 */
function refundScale(fact: PaidOrderFact): { netPence: number; totalPence: number } {
  return { netPence: fact.netPence, totalPence: fact.totalPence };
}

function scaledShare(
  amountPence: number,
  netPence: number,
  totalPence: number,
): number {
  if (totalPence <= 0 || netPence <= 0 || amountPence === 0) return 0;
  return (amountPence * netPence) / totalPence;
}

/** Margin % to one decimal. null when there is no costed revenue. */
export function marginPercent(
  profitPence: number,
  costedRevenuePence: number,
): number | null {
  if (costedRevenuePence <= 0) return null;
  return Math.round((profitPence / costedRevenuePence) * 1000) / 10;
}

export function coveragePercent(
  costedRevenuePence: number,
  allLineRevenuePence: number,
  uncostedQuantity: number,
): number {
  if (allLineRevenuePence <= 0) return uncostedQuantity > 0 ? 0 : 100;
  return Math.round((costedRevenuePence / allLineRevenuePence) * 100);
}

/**
 * Gross profit for one period of paid orders.
 *
 * Uncosted lines (cost_pence_snapshot NULL) are excluded from profit and
 * margin — never treated as zero cost — and counted in uncostedQuantity.
 *
 * Rounding: each line's integer pence is scaled by the order refund ratio,
 * the unrounded shares are summed, then each period (or product) total is
 * rounded once to the nearest penny with Math.round.
 */
export function summarizePeriodProfit(
  periodFacts: PaidOrderFact[],
  items: LineItemRow[],
): PeriodProfit {
  const factById = new Map(periodFacts.map((row) => [row.orderId, row]));

  let costedRevenueAcc = 0;
  let costedProfitAcc = 0;
  let allRevenueAcc = 0;
  let uncostedQuantity = 0;
  let costedLineCount = 0;

  const grouped = new Map<
    string,
    {
      productId: string | null;
      name: string;
      profitAcc: number;
      costedRevenueAcc: number;
      costedLineCount: number;
    }
  >();

  for (const item of items) {
    const fact = factById.get(item.orderId);
    if (!fact) continue;

    const { netPence, totalPence } = refundScale(fact);
    const line = lineProfit(
      item.quantity,
      item.unitPricePence,
      item.costPenceSnapshot,
    );
    const scaledRevenue = scaledShare(line.revenuePence, netPence, totalPence);
    allRevenueAcc += scaledRevenue;

    const key = productKey(item);
    const current = grouped.get(key) ?? {
      productId: item.productId,
      name: item.productName,
      profitAcc: 0,
      costedRevenueAcc: 0,
      costedLineCount: 0,
    };

    if (line.profitPence == null || line.costPence == null) {
      uncostedQuantity += item.quantity;
      grouped.set(key, current);
      continue;
    }

    const scaledProfit = scaledShare(line.profitPence, netPence, totalPence);
    costedLineCount += 1;
    costedRevenueAcc += scaledRevenue;
    costedProfitAcc += scaledProfit;
    current.costedLineCount += 1;
    current.costedRevenueAcc += scaledRevenue;
    current.profitAcc += scaledProfit;
    grouped.set(key, current);
  }

  // Round once at the end per total (nearest penny).
  const costedRevenuePence = Math.round(costedRevenueAcc);
  const allLineRevenuePence = Math.round(allRevenueAcc);
  const profitPence =
    costedLineCount === 0 ? null : Math.round(costedProfitAcc);

  const products: ProductProfitRow[] = [...grouped.values()].map((row) => {
    const productCostedRevenue = Math.round(row.costedRevenueAcc);
    const productProfit =
      row.costedLineCount === 0 ? null : Math.round(row.profitAcc);
    return {
      productId: row.productId,
      name: row.name,
      profitPence: productProfit,
      marginPercent:
        productProfit == null
          ? null
          : marginPercent(productProfit, productCostedRevenue),
      costedRevenuePence: productCostedRevenue,
    };
  });

  return {
    profitPence,
    marginPercent:
      profitPence == null ? null : marginPercent(profitPence, costedRevenuePence),
    costedRevenuePence,
    allLineRevenuePence,
    coveragePercent: coveragePercent(
      costedRevenuePence,
      allLineRevenuePence,
      uncostedQuantity,
    ),
    uncostedQuantity,
    costedLineCount,
    products,
  };
}

export function productProfitKey(
  productId: string | null,
  name: string,
): string {
  return productId ?? `name:${name}`;
}

export function summarizeLiveProfit(
  facts: PaidOrderFact[],
  items: LineItemRow[],
  range: AnalyticsRange,
  now = new Date(),
): LiveProfit {
  const current = currentWindow(range, now);
  const previous = previousWindow(range, current);
  const currentFacts = facts.filter((row) => inWindow(row.paidAt, current));
  const previousFacts = facts.filter((row) => inWindow(row.paidAt, previous));
  const currentProfit = summarizePeriodProfit(currentFacts, items);
  const previousProfit = summarizePeriodProfit(previousFacts, items);

  const profitChange =
    currentProfit.profitPence == null
      ? null
      : percentChange(
          currentProfit.profitPence,
          previousProfit.profitPence ?? 0,
        );

  return {
    current: currentProfit,
    previous: previousProfit,
    profitChange,
  };
}
