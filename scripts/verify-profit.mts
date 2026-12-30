/**
 * Step 58e — gross profit maths for the Analytics page.
 * Pure helper cases only. No database writes.
 *
 *   npx --yes tsx scripts/verify-profit.mts
 */
import type { LineItemRow, PaidOrderFact } from "../src/lib/analytics/paid-orders.ts";
import {
  coveragePercent,
  marginPercent,
  summarizeLiveProfit,
  summarizePeriodProfit,
} from "../src/lib/analytics/profit.ts";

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

function fact(
  partial: Partial<PaidOrderFact> & Pick<PaidOrderFact, "orderId">,
): PaidOrderFact {
  const totalPence = partial.totalPence ?? 1000;
  const refundedPence = partial.refundedPence ?? 0;
  return {
    customerId: null,
    paidAt: "2026-12-15T12:00:00.000Z",
    status: "PAID",
    channel: "storefront",
    ...partial,
    totalPence,
    refundedPence,
    netPence: partial.netPence ?? Math.max(0, totalPence - refundedPence),
  };
}

function item(
  partial: Partial<LineItemRow> & Pick<LineItemRow, "orderId">,
): LineItemRow {
  return {
    quantity: 1,
    unitPricePence: 1000,
    productId: "tea",
    productName: "Tea",
    costPenceSnapshot: 400,
    ...partial,
  };
}

async function main() {
  await check("all costed lines add into profit and 100% coverage", () => {
    const facts = [
      fact({ orderId: "o1", totalPence: 2000 }),
      fact({ orderId: "o2", totalPence: 1500 }),
    ];
    const items = [
      item({ orderId: "o1", quantity: 2, unitPricePence: 1000, costPenceSnapshot: 400 }),
      item({
        orderId: "o2",
        productId: "honey",
        productName: "Honey",
        unitPricePence: 1500,
        costPenceSnapshot: 700,
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === 1200 + 800, `profit ${profit.profitPence}`);
    assert(profit.costedRevenuePence === 3500, `revenue ${profit.costedRevenuePence}`);
    assert(profit.coveragePercent === 100, `coverage ${profit.coveragePercent}`);
    assert(profit.uncostedQuantity === 0, `uncosted ${profit.uncostedQuantity}`);
    assert(profit.marginPercent === 57.1, `margin ${profit.marginPercent}`);
  });

  await check("uncosted lines are excluded and coverage uses costed / all line revenue", () => {
    const facts = [
      fact({ orderId: "o1", totalPence: 2000 }),
      fact({ orderId: "o2", totalPence: 1500 }),
    ];
    const items = [
      item({ orderId: "o1", quantity: 2, unitPricePence: 1000, costPenceSnapshot: 400 }),
      item({
        orderId: "o2",
        productId: "mug",
        productName: "Mug",
        unitPricePence: 1500,
        costPenceSnapshot: null,
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === 1200, `profit ${profit.profitPence}`);
    assert(profit.costedRevenuePence === 2000, `costed ${profit.costedRevenuePence}`);
    assert(profit.allLineRevenuePence === 3500, `all ${profit.allLineRevenuePence}`);
    assert(profit.coveragePercent === 57, `coverage ${profit.coveragePercent}`);
    assert(profit.uncostedQuantity === 1, `uncosted ${profit.uncostedQuantity}`);
    assert(profit.marginPercent === 60, `margin ${profit.marginPercent}`);
  });

  await check("fully uncosted period returns null profit, not zero", () => {
    const facts = [fact({ orderId: "o1", totalPence: 1500 })];
    const items = [
      item({
        orderId: "o1",
        unitPricePence: 1500,
        costPenceSnapshot: null,
        productId: "mug",
        productName: "Mug",
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === null, `profit ${profit.profitPence}`);
    assert(profit.marginPercent === null, `margin ${profit.marginPercent}`);
    assert(profit.coveragePercent === 0, `coverage ${profit.coveragePercent}`);
    assert(coveragePercent(0, 1500, 1) === 0, "coverage helper");
  });

  await check("partial refund scales revenue and cost by the same net/total ratio", () => {
    const facts = [
      fact({
        orderId: "o1",
        totalPence: 2000,
        refundedPence: 500,
        netPence: 1500,
      }),
    ];
    const items = [
      item({
        orderId: "o1",
        unitPricePence: 2000,
        costPenceSnapshot: 800,
        productId: "honey",
        productName: "Honey",
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    // 2000 * 0.75 = 1500 revenue, 800 * 0.75 = 600 cost, profit 900
    assert(profit.profitPence === 900, `profit ${profit.profitPence}`);
    assert(profit.costedRevenuePence === 1500, `revenue ${profit.costedRevenuePence}`);
    assert(profit.marginPercent === 60, `margin ${profit.marginPercent}`);
  });

  await check("full refund contributes zero profit on costed lines", () => {
    const facts = [
      fact({
        orderId: "o1",
        totalPence: 2000,
        refundedPence: 2000,
        netPence: 0,
      }),
      fact({ orderId: "o2", totalPence: 1000 }),
    ];
    const items = [
      item({ orderId: "o1", quantity: 2, unitPricePence: 1000, costPenceSnapshot: 400 }),
      item({ orderId: "o2", unitPricePence: 1000, costPenceSnapshot: 400 }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === 600, `profit ${profit.profitPence}`);
    assert(profit.costedRevenuePence === 1000, `revenue ${profit.costedRevenuePence}`);
  });

  await check("quantity greater than 1 multiplies unit price and unit cost", () => {
    const facts = [fact({ orderId: "o1", totalPence: 3000 })];
    const items = [
      item({
        orderId: "o1",
        quantity: 3,
        unitPricePence: 1000,
        costPenceSnapshot: 400,
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === 1800, `profit ${profit.profitPence}`);
    assert(profit.costedRevenuePence === 3000, `revenue ${profit.costedRevenuePence}`);
  });

  await check("margin rounds to one decimal", () => {
    assert(marginPercent(1, 3) === 33.3, `1/3 ${marginPercent(1, 3)}`);
    assert(marginPercent(2, 3) === 66.7, `2/3 ${marginPercent(2, 3)}`);
    assert(marginPercent(2775, 4500) === 61.7, `2775/4500 ${marginPercent(2775, 4500)}`);
    assert(marginPercent(100, 0) === null, "no costed revenue");
  });

  await check("delivery fee is excluded because profit uses goods lines only", () => {
    const goodsTotal = 1000;
    const deliveryFeePence = 350;
    const facts = [fact({ orderId: "o1", totalPence: goodsTotal })];
    const items = [
      item({ orderId: "o1", unitPricePence: 1000, costPenceSnapshot: 400 }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === 600, `profit ${profit.profitPence}`);
    assert(profit.costedRevenuePence === 1000, `revenue ${profit.costedRevenuePence}`);
    const inflatedIfDeliveryCounted = goodsTotal + deliveryFeePence - 400;
    assert(
      profit.profitPence !== inflatedIfDeliveryCounted,
      "delivery inflated profit",
    );
    assert(profit.allLineRevenuePence === goodsTotal, "line revenue ignored delivery");
  });

  await check("period boundaries keep prior-period profit for the change", () => {
    const now = new Date("2026-12-30T12:00:00.000Z");
    const facts = [
      fact({
        orderId: "prev",
        paidAt: "2026-11-15T12:00:00.000Z",
        totalPence: 1000,
      }),
      fact({
        orderId: "cur",
        paidAt: "2026-12-15T12:00:00.000Z",
        totalPence: 2000,
      }),
      fact({
        orderId: "old",
        paidAt: "2026-10-15T12:00:00.000Z",
        totalPence: 5000,
      }),
      fact({
        orderId: "edge",
        paidAt: "2026-12-01T00:00:00.000Z",
        totalPence: 1000,
      }),
    ];
    const items = [
      item({ orderId: "prev", unitPricePence: 1000, costPenceSnapshot: 400 }),
      item({
        orderId: "cur",
        quantity: 2,
        unitPricePence: 1000,
        costPenceSnapshot: 400,
      }),
      item({
        orderId: "old",
        quantity: 5,
        unitPricePence: 1000,
        costPenceSnapshot: 100,
      }),
      item({ orderId: "edge", unitPricePence: 1000, costPenceSnapshot: 400 }),
    ];
    const live = summarizeLiveProfit(facts, items, "month", now);
    assert(live.current.profitPence === 1800, `current ${live.current.profitPence}`);
    assert(live.previous.profitPence === 600, `previous ${live.previous.profitPence}`);
    assert(live.profitChange === 200, `change ${live.profitChange}`);
  });

  await check("zero-revenue period returns null profit", () => {
    const live = summarizeLiveProfit([], [], "month", new Date("2026-12-30T12:00:00.000Z"));
    assert(live.current.profitPence === null, `profit ${live.current.profitPence}`);
    assert(live.current.marginPercent === null, `margin ${live.current.marginPercent}`);
    assert(live.current.coveragePercent === 100, `coverage ${live.current.coveragePercent}`);
    assert(live.profitChange === null, `change ${live.profitChange}`);
  });

  await check("two orders with one uncosted line only count the costed order", () => {
    const facts = [
      fact({ orderId: "costed", totalPence: 1000 }),
      fact({ orderId: "open", totalPence: 1500 }),
    ];
    const items = [
      item({ orderId: "costed", unitPricePence: 1000, costPenceSnapshot: 400 }),
      item({
        orderId: "open",
        unitPricePence: 1500,
        costPenceSnapshot: null,
        productId: "mug",
        productName: "Mug",
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    assert(profit.profitPence === 600, `profit ${profit.profitPence}`);
    assert(profit.uncostedQuantity === 1, `uncosted ${profit.uncostedQuantity}`);
    const mug = profit.products.find((row) => row.productId === "mug");
    assert(mug?.profitPence === null, "mug profit should be missing");
  });

  await check("top-product profit equals the sum of that product's costed lines", () => {
    const facts = [
      fact({ orderId: "o1", totalPence: 2000 }),
      fact({
        orderId: "o2",
        totalPence: 2000,
        refundedPence: 500,
        netPence: 1500,
      }),
      fact({ orderId: "o3", totalPence: 1500 }),
    ];
    const items = [
      item({
        orderId: "o1",
        quantity: 2,
        unitPricePence: 1000,
        costPenceSnapshot: 400,
      }),
      item({
        orderId: "o2",
        unitPricePence: 2000,
        costPenceSnapshot: 800,
        productId: "honey",
        productName: "Honey",
      }),
      item({
        orderId: "o3",
        unitPricePence: 1500,
        costPenceSnapshot: null,
        productId: "mug",
        productName: "Mug",
      }),
    ];
    const profit = summarizePeriodProfit(facts, items);
    const tea = profit.products.find((row) => row.productId === "tea");
    const honey = profit.products.find((row) => row.productId === "honey");
    assert(tea?.profitPence === 1200, `tea ${tea?.profitPence}`);
    assert(honey?.profitPence === 900, `honey ${honey?.profitPence}`);
    assert(
      (tea?.profitPence ?? 0) + (honey?.profitPence ?? 0) === profit.profitPence,
      `sum ${tea?.profitPence}+${honey?.profitPence} vs ${profit.profitPence}`,
    );
  });

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=0`);
  process.exit(failed ? 1 : 0);
}

void main();
