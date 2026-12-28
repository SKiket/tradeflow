/**
 * Pay result pages: EN/FR keys, language order, French paid-total lines.
 *
 *   npx --yes tsx scripts/verify-pay-pages-i18n.mts
 */
import { MESSAGES, t } from "../src/lib/i18n/index.ts";
import {
  PAY_PAGE_MESSAGE_IDS,
  resolvePayPageLang,
} from "../src/lib/i18n/pay-page.ts";
import { paidTotalDisplay } from "../src/lib/orders/paid-total.ts";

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

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
}

async function main() {
  await withCap("a", "EN and FR keys", () => {
    for (const key of PAY_PAGE_MESSAGE_IDS) {
      const row = MESSAGES[key];
      const en = row?.en ?? "";
      const fr = row?.fr ?? "";
      check("a", `${key} EN exists`, Boolean(en.trim()), en);
      check("a", `${key} FR exists`, Boolean(fr.trim()), fr);
      check(
        "a",
        `${key} same placeholders`,
        placeholders(en).join(",") === placeholders(fr).join(","),
        `${placeholders(en).join(",")} vs ${placeholders(fr).join(",")}`,
      );
    }
  });

  await withCap("b", "language resolution order", () => {
    check(
      "b",
      "customer pref wins over Accept-Language",
      resolvePayPageLang({
        customerPreferredLanguage: "en",
        acceptLanguage: "fr-FR,fr;q=0.9",
      }) === "en" &&
        resolvePayPageLang({
          customerPreferredLanguage: "fr",
          acceptLanguage: "en-GB,en;q=0.9",
        }) === "fr",
    );
    check(
      "b",
      "Accept-Language fr used when no order",
      resolvePayPageLang({
        customerPreferredLanguage: null,
        acceptLanguage: "fr-FR,fr;q=0.9,en;q=0.8",
      }) === "fr",
    );
    check(
      "b",
      "default en",
      resolvePayPageLang({
        customerPreferredLanguage: null,
        acceptLanguage: null,
      }) === "en" &&
        resolvePayPageLang({
          customerPreferredLanguage: null,
          acceptLanguage: "de-DE,de;q=0.9",
        }) === "en",
    );
  });

  await withCap("c", "paid-total lines in FR", () => {
    const fee = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: 749,
      deliveryMethod: "delivery",
      lang: "fr",
    });
    check(
      "c",
      "FR fee line",
      fee.deliveryLine === "Inclut £7.49 de livraison",
      String(fee.deliveryLine),
    );
    const free = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: 0,
      deliveryMethod: "delivery",
      lang: "fr",
    });
    check(
      "c",
      "FR free line",
      free.deliveryLine === "Livraison gratuite incluse",
      String(free.deliveryLine),
    );
    const collect = paidTotalDisplay({
      totalPence: 2400,
      deliveryFeePence: 0,
      deliveryMethod: "collect",
      lang: "fr",
    });
    check("c", "FR collection has no line", collect.deliveryLine === null);
    check(
      "c",
      "FR copy via t()",
      t("pay.includes_delivery", "fr", { fee: "£7.49" }) ===
        "Inclut £7.49 de livraison",
    );
  });

  console.log("");
  for (const caseId of ["a", "b", "c"]) {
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
