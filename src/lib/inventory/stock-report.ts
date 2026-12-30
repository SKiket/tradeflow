import { availableQuantity, isVariantLowStock } from "@/lib/products/stock";

export const STOCK_TABLE_PAGE_SIZE = 50;
export const SOLD_LOOKBACK_DAYS = 30;

export type StockVariantInput = {
  variantId: string;
  productId: string;
  productName: string;
  variantLabel: string | null;
  stockQuantity: number;
  reservedQuantity: number;
  lowStockThreshold: number;
  trackInventory: boolean;
  avgCostPence: number | null;
  sold30d: number;
  lastSupplier: string | null;
  lastUnitCostPence: number | null;
};

export type MissingCostItem = {
  variantId: string;
  productId: string;
  productName: string;
  variantLabel: string | null;
};

export type ReorderItem = {
  variantId: string;
  productId: string;
  productName: string;
  variantLabel: string | null;
  available: number;
  threshold: number;
  sold30d: number;
  daysLeft: number | null;
  suggestedQty: number | null;
  lastSupplier: string | null;
  lastUnitCostPence: number | null;
};

export type StockTableRow = {
  variantId: string;
  productId: string;
  productName: string;
  variantLabel: string | null;
  onHand: number;
  avgCostPence: number | null;
  valuePence: number | null;
};

export type StockReport = {
  stockValuePence: number;
  costedCount: number;
  missingCostCount: number;
  missingCost: MissingCostItem[];
  reorder: ReorderItem[];
  reorderCount: number;
  table: StockTableRow[];
};

/** Physical stock × average cost. NULL cost stays out of the total. */
export function variantStockValuePence(
  stockQuantity: number,
  avgCostPence: number | null,
): number | null {
  if (avgCostPence == null) return null;
  return stockQuantity * avgCostPence;
}

/** Whole days of cover at the last-30-day pace. Null when there were no sales. */
export function daysLeftAtPace(
  available: number,
  sold30d: number,
): number | null {
  if (sold30d <= 0) return null;
  if (available <= 0) return 0;
  return Math.floor((available * SOLD_LOOKBACK_DAYS) / sold30d);
}

/** Hint only: units needed to cover 30 days of recent sales. */
export function suggestedReorderQty(
  available: number,
  sold30d: number,
): number | null {
  if (sold30d <= 0) return null;
  return Math.max(0, Math.ceil(sold30d) - available);
}

export function soldUnitsFromSaleChange(change: number): number {
  return change < 0 ? -change : 0;
}

export function itemLabel(
  productName: string,
  variantLabel: string | null,
): string {
  const label = variantLabel?.trim();
  return label ? `${productName} (${label})` : productName;
}

export function reorderCopyLine(item: ReorderItem): string {
  const name = itemLabel(item.productName, item.variantLabel);
  const qty =
    item.suggestedQty == null ? "" : `: ${item.suggestedQty}`;
  const supplier = item.lastSupplier?.trim()
    ? ` (${item.lastSupplier.trim()})`
    : "";
  return `${name}${qty}${supplier}`;
}

export function sortReorder(items: ReorderItem[]): ReorderItem[] {
  return [...items].sort((a, b) => {
    const aHas = a.daysLeft != null;
    const bHas = b.daysLeft != null;
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (aHas && bHas && a.daysLeft !== b.daysLeft) {
      return (a.daysLeft as number) - (b.daysLeft as number);
    }
    if (a.available !== b.available) return a.available - b.available;
    return itemLabel(a.productName, a.variantLabel).localeCompare(
      itemLabel(b.productName, b.variantLabel),
    );
  });
}

export function sortStockTable(rows: StockTableRow[]): StockTableRow[] {
  return [...rows].sort((a, b) => {
    const aVal = a.valuePence;
    const bVal = b.valuePence;
    if (aVal == null && bVal == null) {
      return itemLabel(a.productName, a.variantLabel).localeCompare(
        itemLabel(b.productName, b.variantLabel),
      );
    }
    if (aVal == null) return 1;
    if (bVal == null) return -1;
    if (aVal !== bVal) return bVal - aVal;
    return itemLabel(a.productName, a.variantLabel).localeCompare(
      itemLabel(b.productName, b.variantLabel),
    );
  });
}

export function buildStockReport(variants: StockVariantInput[]): StockReport {
  const tracked = variants.filter((row) => row.trackInventory);
  let stockValuePence = 0;
  let costedCount = 0;
  const missingCost: MissingCostItem[] = [];
  const reorder: ReorderItem[] = [];
  const table: StockTableRow[] = [];

  for (const row of tracked) {
    const valuePence = variantStockValuePence(
      row.stockQuantity,
      row.avgCostPence,
    );
    if (valuePence == null) {
      missingCost.push({
        variantId: row.variantId,
        productId: row.productId,
        productName: row.productName,
        variantLabel: row.variantLabel,
      });
    } else {
      stockValuePence += valuePence;
      costedCount += 1;
    }

    table.push({
      variantId: row.variantId,
      productId: row.productId,
      productName: row.productName,
      variantLabel: row.variantLabel,
      onHand: row.stockQuantity,
      avgCostPence: row.avgCostPence,
      valuePence,
    });

    const available = availableQuantity(row.stockQuantity, row.reservedQuantity);
    if (
      isVariantLowStock({
        track_inventory: row.trackInventory,
        stock_quantity: row.stockQuantity,
        reserved_quantity: row.reservedQuantity,
        low_stock_threshold: row.lowStockThreshold,
      })
    ) {
      reorder.push({
        variantId: row.variantId,
        productId: row.productId,
        productName: row.productName,
        variantLabel: row.variantLabel,
        available,
        threshold: row.lowStockThreshold,
        sold30d: row.sold30d,
        daysLeft: daysLeftAtPace(available, row.sold30d),
        suggestedQty: suggestedReorderQty(available, row.sold30d),
        lastSupplier: row.lastSupplier,
        lastUnitCostPence: row.lastUnitCostPence,
      });
    }
  }

  const sortedReorder = sortReorder(reorder);
  return {
    stockValuePence,
    costedCount,
    missingCostCount: missingCost.length,
    missingCost,
    reorder: sortedReorder,
    reorderCount: sortedReorder.length,
    table: sortStockTable(table),
  };
}
