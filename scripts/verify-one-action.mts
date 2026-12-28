/**
 * One next action per order, plain order-type text, delivery to-prepare badge.
 * Pure helpers and source checks. No database access.
 *
 *   npx --yes tsx scripts/verify-one-action.mts
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { t } from "../src/lib/i18n/index.ts";
import { deliveryBadge, orderTypeLabel } from "../src/lib/orders/collect-badge.ts";
import { collectPrimaryAction } from "../src/lib/orders/ready-for-collection.ts";
import { ORDER_STATUS } from "../src/lib/orders/status.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_MS = 120_000;
const read = (path: string) => readFileSync(resolve(root, path), "utf8");
const actions = read("src/app/dashboard/orders/[orderId]/order-actions.tsx");
const table = read("src/app/dashboard/orders/orders-table.tsx");
const detail = read("src/app/dashboard/orders/[orderId]/page.tsx");
const AT = "2026-12-28T10:00:00.000Z";

const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: string[] = [];

function check(caseId: string, name: string, ok: boolean, detailText = "") {
  results.push({ caseId, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${caseId} ${name}${detailText ? ` — ${detailText}` : ""}`);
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

const action = (status: string, ready: string | null, columnAvailable = true) =>
  collectPrimaryAction({
    status,
    deliveryMethod: "collect",
    readyForCollectionAt: ready,
    columnAvailable,
  });

const collectStart = actions.indexOf("{canCollect ? (");
const collectBlock = actions.slice(collectStart, actions.indexOf("{canDispatch && (", collectStart));
const linkStart = collectBlock.lastIndexOf('{collectAction === "ready" ? (');
const primaryStart = collectBlock.indexOf(') : collectAction === "collect" ? (');
const linkBranch = collectBlock.slice(linkStart, primaryStart);
const primaryBranch = collectBlock.slice(primaryStart);

async function main() {
  await withCap("a", "collect PAID not ready", () => {
    check("a", "primary action is ready", action(ORDER_STATUS.PAID, null) === "ready");
    check(
      "a",
      "ready button only in ready state",
      /\{collectAction === "ready" \? \(\s*<Button[\s\S]*?data-tf-ready-collection-button/.test(collectBlock),
    );
    check(
      "a",
      "no primary Mark as collected in ready state",
      linkStart > 0 && primaryStart > linkStart && !linkBranch.includes("data-tf-collect-button"),
    );
    check(
      "a",
      "small already-handed-over link",
      linkBranch.includes('variant="link"') &&
        linkBranch.includes('t("collect.already_handed_over", lang)') &&
        t("collect.already_handed_over", "en") === "Already handed over? Mark as collected" &&
        t("collect.already_handed_over", "fr") === "Déjà remis ? Marquer comme retiré",
    );
    check("a", "help text before ready", t("collect.help_ready", "en") === "Tell the buyer when it is ready to collect.");
  });

  await withCap("b", "collect PAID ready", () => {
    check("b", "primary action is collect", action(ORDER_STATUS.PAID, AT) === "collect");
    check(
      "b",
      "only Mark as collected in that state",
      primaryBranch.includes("data-tf-collect-button") &&
        !primaryBranch.includes("data-tf-already-handed-over") &&
        !primaryBranch.includes("data-tf-ready-collection-button"),
    );
    check("b", "ready-sent line kept", collectBlock.includes("data-tf-ready-collection-sent"));
    check("b", "help text after ready", t("collect.help_collected", "en") === "Mark it as collected when the buyer picks it up.");
    check("b", "missing column still allows collect", action(ORDER_STATUS.PAID, null, false) === "collect");
  });

  await withCap("c", "collect DELIVERED", () => {
    check("c", "no collect action", action(ORDER_STATUS.DELIVERED, AT) === null && action(ORDER_STATUS.DELIVERED, null) === null);
    check("c", "block gated on PAID", actions.includes("const canCollect = status === ORDER_STATUS.PAID && isCollect;"));
  });

  await withCap("d", "delivery badge", () => {
    const badge = (status: string, packedAt: string | null, lang = "en") =>
      deliveryBadge({ deliveryMethod: "delivery", status, packedAt, lang });
    check("d", "EN unpacked PAID", badge(ORDER_STATUS.PAID, null)?.label === "Paid, to prepare");
    check("d", "FR unpacked PAID", badge(ORDER_STATUS.PAID, null, "fr")?.label === "Payé, à préparer");
    check("d", "packed unchanged", badge(ORDER_STATUS.PAID, AT) === null);
    check("d", "dispatched unchanged", badge(ORDER_STATUS.DISPATCHED, null) === null);
    check("d", "delivered unchanged", badge(ORDER_STATUS.DELIVERED, null) === null);
    check("d", "used on list and order page", table.includes("deliveryBadge({") && detail.includes("deliveryBadge({"));
  });

  await withCap("e", "order type text", () => {
    const want: Array<[string, string, string]> = [
      ["collect", "en", "Collection"],
      ["delivery", "en", "Delivery"],
      ["collect", "fr", "Retrait"],
      ["delivery", "fr", "Livraison"],
    ];
    for (const [method, lang, label] of want) {
      check("e", `${lang} ${method}`, orderTypeLabel(method, lang) === label, label);
    }
    const start = table.indexOf("function OrderTypeTag");
    const tag = table.slice(start, table.indexOf("export function OrdersTable", start));
    check(
      "e",
      "plain text, no pill",
      start > 0 &&
        !/rounded|border|bg-/.test(tag) &&
        !table.includes("data-tf-collect-tag") &&
        (table.match(/<OrderTypeTag /g) ?? []).length === 2,
    );
  });

  await withCap("f", "same collect endpoint", () => {
    check(
      "f",
      "link and button share markCollected",
      linkBranch.includes("onClick={markCollected}") && primaryBranch.includes("onClick={markCollected}"),
    );
    check(
      "f",
      "markCollected posts to /collect",
      /function markCollected\(\) \{\s*void run\("collect", async \(\) => \{\s*await postAction\(`\/api\/orders\/\$\{orderId\}\/collect`\);/.test(actions),
    );
  });

  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e", "f"]) {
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
