import { nextAverageCostPence } from "./average-cost";

/**
 * Pounds text to integer pence. Accepts "2", "2.5" and "2.50".
 * Rejects empty, negative, comma decimals, and more than 2 decimal places.
 */
export function poundsInputToPence(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  const [pounds, fraction = ""] = value.split(".");
  const pence = Number(pounds) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isInteger(pence) || pence < 0 || pence > 10_000_000) return null;
  return pence;
}

export function parseReceiveQuantity(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return null;
  const quantity = Number(value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) return null;
  return quantity;
}

export function receivePreview(input: {
  stock: number;
  avgCostPence: number | null;
  quantity: number;
  unitCostPence: number;
}) {
  return {
    stockBefore: input.stock,
    stockAfter: input.stock + input.quantity,
    avgBefore: input.avgCostPence,
    avgAfter: nextAverageCostPence(
      input.stock,
      input.avgCostPence,
      input.quantity,
      input.unitCostPence,
    ),
  };
}
