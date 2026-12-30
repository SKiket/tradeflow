/**
 * Step 58d — stock report calculations.
 * Pure helper cases only. No database writes.
 *
 *   npx --yes tsx scripts/verify-stock-report.mts
 */
import {
  buildStockReport,
  daysLeftAtPace,
  suggestedReorderQty,
  variantStockValuePence,
  type StockVariantInput,
} from "../src/lib/inventory/stock-report.ts";
import { isVariantLowStock } from "../src/lib/products/stock.ts";

const CHECK_MS = 120_000;
const results: boolean[] = [];

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function variant(
  partial: Partial<StockVariantInput> & Pick<StockVariantInput, "variantId" | "productName">,
): StockVariantInput {
  return {
    productId: partial.productId ?? partial.variantId,
    variantLabel: "Default",
    stockQuantity: 10,
    reservedQuantity: 0,
    lowStockThreshold: 5,
    trackInventory: true,
    avgCostPence: 100,
    sold30d: 0,
    lastSupplier: null,
    lastUnitCostPence: null,
    ...partial,
  };
}

async function main() {
  await check("all costed variants add into the stock value", () => {
    const report = buildStockReport([
      variant({ variantId: "a", productName: "Tea", stockQuantity: 4, avgCostPence: 150 }),
      variant({ variantId: "b", productName: "Mug", stockQuantity: 2, avgCostPence: 300 }),
    ]);
    assert(report.stockValuePence === 4 * 150 + 2 * 300, `value ${report.stockValuePence}`);
    assert(report.costedCount === 2, `costed ${report.costedCount}`);
    assert(report.missingCostCount === 0, `missing ${report.missingCostCount}`);
  });

  await check("uncosted variants are excluded from value and counted separately", () => {
    const report = buildStockReport([
      variant({ variantId: "a", productName: "Tea", stockQuantity: 4, avgCostPence: 150 }),
      variant({ variantId: "b", productName: "Mug", stockQuantity: 9, avgCostPence: null }),
    ]);
    assert(report.stockValuePence === 600, `value ${report.stockValuePence}`);
    assert(report.costedCount === 1, `costed ${report.costedCount}`);
    assert(report.missingCostCount === 1, `missing ${report.missingCostCount}`);
    assert(report.missingCost[0]?.productName === "Mug", "missing name");
    assert(variantStockValuePence(9, null) === null, "null cost became a value");
    assert(report.table.find((row) => row.variantId === "b")?.valuePence === null, "table treated null as zero");
  });

  await check("zero stock contributes zero value when a cost is set", () => {
    const report = buildStockReport([
      variant({
        variantId: "a",
        productName: "Tea",
        stockQuantity: 0,
        avgCostPence: 220,
        lowStockThreshold: 5,
      }),
    ]);
    assert(report.stockValuePence === 0, `value ${report.stockValuePence}`);
    assert(report.costedCount === 1, "costed");
    assert(report.reorderCount === 1, "zero stock should need reorder");
  });

  await check("reserved units stay in stock value and reduce available", () => {
    const report = buildStockReport([
      variant({
        variantId: "a",
        productName: "Tea",
        stockQuantity: 10,
        reservedQuantity: 8,
        avgCostPence: 200,
        lowStockThreshold: 5,
      }),
    ]);
    assert(report.stockValuePence === 2000, `value ${report.stockValuePence}`);
    assert(report.reorder[0]?.available === 2, `available ${report.reorder[0]?.available}`);
    assert(report.table[0]?.onHand === 10, "on hand dropped reserved units");
  });

  await check("no sales means no days-left and no suggestion", () => {
    assert(daysLeftAtPace(4, 0) === null, "days left invented");
    assert(suggestedReorderQty(4, 0) === null, "suggestion invented");
    const report = buildStockReport([
      variant({
        variantId: "a",
        productName: "Tea",
        stockQuantity: 2,
        sold30d: 0,
        lowStockThreshold: 5,
      }),
    ]);
    assert(report.reorder[0]?.daysLeft === null, "row days left");
    assert(report.reorder[0]?.suggestedQty === null, "row suggestion");
  });

  await check("sales above stock give 0 days left and a suggestion", () => {
    assert(daysLeftAtPace(0, 12) === 0, `days ${daysLeftAtPace(0, 12)}`);
    assert(suggestedReorderQty(0, 12) === 12, `suggest ${suggestedReorderQty(0, 12)}`);
    const report = buildStockReport([
      variant({
        variantId: "a",
        productName: "Tea",
        stockQuantity: 1,
        reservedQuantity: 1,
        sold30d: 12,
        lowStockThreshold: 5,
      }),
    ]);
    assert(report.reorder[0]?.available === 0, "available");
    assert(report.reorder[0]?.daysLeft === 0, "days left");
    assert(report.reorder[0]?.suggestedQty === 12, "suggestion");
  });

  await check("days left rounds down", () => {
    assert(daysLeftAtPace(3, 7) === 12, `got ${daysLeftAtPace(3, 7)}`);
    assert(daysLeftAtPace(1, 30) === 1, `got ${daysLeftAtPace(1, 30)}`);
    assert(daysLeftAtPace(1, 31) === 0, `got ${daysLeftAtPace(1, 31)}`);
  });

  await check("reorder sort is fewest days left, then no-sales, then available", () => {
    const report = buildStockReport([
      variant({
        variantId: "none",
        productName: "No sales",
        stockQuantity: 1,
        sold30d: 0,
        lowStockThreshold: 5,
      }),
      variant({
        variantId: "slow",
        productName: "Slow",
        stockQuantity: 4,
        sold30d: 4,
        lowStockThreshold: 5,
      }),
      variant({
        variantId: "fast",
        productName: "Fast",
        stockQuantity: 1,
        sold30d: 30,
        lowStockThreshold: 5,
      }),
      variant({
        variantId: "none2",
        productName: "Also none",
        stockQuantity: 0,
        sold30d: 0,
        lowStockThreshold: 5,
      }),
    ]);
    const ids = report.reorder.map((row) => row.variantId);
    assert(ids.join(",") === "fast,slow,none2,none", `order ${ids.join(",")}`);
  });

  await check("available equal to the threshold is listed", () => {
    const row = variant({
      variantId: "edge",
      productName: "Edge",
      stockQuantity: 5,
      reservedQuantity: 0,
      lowStockThreshold: 5,
    });
    assert(
      isVariantLowStock({
        track_inventory: true,
        stock_quantity: 5,
        reserved_quantity: 0,
        low_stock_threshold: 5,
      }),
      "helper disagreed",
    );
    const report = buildStockReport([row]);
    assert(report.reorderCount === 1, `count ${report.reorderCount}`);
  });

  await check("available one above the threshold is not listed", () => {
    const report = buildStockReport([
      variant({
        variantId: "ok",
        productName: "Ok",
        stockQuantity: 6,
        reservedQuantity: 0,
        lowStockThreshold: 5,
      }),
    ]);
    assert(report.reorderCount === 0, `count ${report.reorderCount}`);
  });

  await check("untracked variants are ignored", () => {
    const report = buildStockReport([
      variant({
        variantId: "u",
        productName: "Untracked",
        trackInventory: false,
        stockQuantity: 1,
        avgCostPence: 999,
        lowStockThreshold: 5,
      }),
    ]);
    assert(report.stockValuePence === 0, "untracked in value");
    assert(report.table.length === 0, "untracked in table");
    assert(report.reorderCount === 0, "untracked in reorder");
  });

  await check("suggestion is enough for 30 days of sales", () => {
    assert(suggestedReorderQty(3, 10) === 7, `got ${suggestedReorderQty(3, 10)}`);
    assert(suggestedReorderQty(20, 10) === 0, `got ${suggestedReorderQty(20, 10)}`);
  });

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=0`);
  process.exit(failed ? 1 : 0);
}

void main();
