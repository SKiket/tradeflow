/**
 * Profit for one order line. cost_pence_snapshot is the per-unit cost at
 * sale time. NULL means the cost was unknown then — never treat it as zero.
 */
export function lineProfit(
  quantity: number,
  unitPricePence: number,
  costPenceSnapshot: number | null,
): {
  revenuePence: number;
  costPence: number | null;
  profitPence: number | null;
} {
  const revenuePence = quantity * unitPricePence;
  if (costPenceSnapshot == null) {
    return { revenuePence, costPence: null, profitPence: null };
  }
  const costPence = quantity * costPenceSnapshot;
  return {
    revenuePence,
    costPence,
    profitPence: revenuePence - costPence,
  };
}
