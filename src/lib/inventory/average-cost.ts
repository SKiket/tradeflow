/**
 * Running average unit cost in integer pence.
 * Mirrors public.receive_stock. NULL average means cost is not set.
 */
export function nextAverageCostPence(
  oldQty: number,
  oldAvgPence: number | null,
  quantity: number,
  unitCostPence: number,
): number {
  if (oldAvgPence == null || oldQty <= 0) return unitCostPence;
  const base = Math.max(oldQty, 0);
  return Math.round((base * oldAvgPence + quantity * unitCostPence) / (base + quantity));
}
