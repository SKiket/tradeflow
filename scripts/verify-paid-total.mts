/**
 * Paid total and delivery line for the payment success page. Pure functions.
 *
 *   npx --yes tsx scripts/verify-paid-total.mts
 */
import {
  deliveryPaidLine,
  paidTotalDisplay,
} from "../src/lib/orders/paid-total.ts";

const CHECK_MS = 120_000;
const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: string[] = [];

function check(caseId: string, name: string, ok: boolean, detail = "") {
  results.push({ caseId, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function withCap(caseId: string, name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
  } catch (err) {
    check(caseId, name, false, err instanceof Error ? err.message : String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function main() {
  await withCap("a", "delivery with fee", () => {
    const got = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: 749,
      deliveryMethod: "delivery",
    });
    check(
      "a",
      "paid is goods + fee",
      got.paidPence === 3149 && got.paidLabel === "£31.49",
      `${got.paidPence} ${got.paidLabel}`,
    );
    check(
      "a",
      "includes fee line",
      got.deliveryLine === "Includes £7.49 delivery",
      String(got.deliveryLine),
    );
  });

  await withCap("b", "delivery with free fee", () => {
    const got = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: 0,
      deliveryMethod: "delivery",
    });
    check("b", "paid is goods", got.paidPence === 2400 && got.paidLabel === "£24.00");
    check(
      "b",
      "free delivery line",
      got.deliveryLine === "Includes free delivery",
      String(got.deliveryLine),
    );
  });

  await withCap("c", "collection", () => {
    const got = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: 0,
      deliveryMethod: "collect",
    });
    check("c", "paid is goods", got.paidPence === 2400);
    check("c", "no extra line", got.deliveryLine === null, String(got.deliveryLine));
  });

  await withCap("d", "null fee", () => {
    const delivery = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: null,
      deliveryMethod: "delivery",
    });
    check(
      "d",
      "null fee on delivery is free",
      delivery.paidPence === 2400 && delivery.deliveryLine === "Includes free delivery",
      String(delivery.deliveryLine),
    );
    const collect = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: null,
      deliveryMethod: "collect",
    });
    check(
      "d",
      "null fee on collection has no line",
      collect.paidPence === 2400 && collect.deliveryLine === null,
    );
    check(
      "d",
      "deliveryPaidLine null fee collect",
      deliveryPaidLine("collect", null) === null,
    );
  });

  console.log("");
  for (const caseId of ["a", "b", "c", "d"]) {
    const rows = results.filter((r) => r.caseId === caseId);
    const passed = rows.filter((r) => r.ok).length;
    console.log(
      `CASE ${caseId}: passed=${passed} failed=${rows.length - passed} skipped=${skipped.filter((s) => s === caseId).length}`,
    );
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`);
  if (failed > 0 || skipped.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
