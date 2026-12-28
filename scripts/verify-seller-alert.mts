/**
 * Seller new-order alert. Pure functions and a mocked template lookup.
 * No database access and no sends.
 *
 *   npx --yes tsx scripts/verify-seller-alert.mts
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  getTemplateDefinition,
  toContentVariables,
} from "../src/lib/channels/templates/registry.ts";
import {
  sellerNewOrderTemplate,
  sellerNewOrderText,
  sellerOrderUrl,
} from "../src/lib/orders/seller-new-order-alert.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_MS = 120_000;
const BASE = "https://zz-test-alerts.example.com";
process.env.NEXT_PUBLIC_APP_URL = BASE;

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

type Row = {
  id: string;
  template_key: string;
  language: string;
  body: string;
  meta_status: string;
  twilio_content_sid: string | null;
  business_id: string | null;
};

function row(language: string, meta_status = "approved", sid: string | null = "HXzz"): Row {
  return {
    id: `zz-${language}`,
    template_key: "seller_new_order_alert",
    language,
    body: "",
    meta_status,
    twilio_content_sid: sid,
    business_id: null,
  };
}

function fakeClient(rows: Row[]): SupabaseClient {
  return {
    from() {
      let found = rows;
      const q = {
        select: () => q,
        eq: (col: keyof Row, v: unknown) => ((found = found.filter((r) => r[col] === v)), q),
        is: (col: keyof Row, v: unknown) => ((found = found.filter((r) => r[col] === v)), q),
        not: (col: keyof Row, _op: string, v: unknown) =>
          ((found = found.filter((r) => r[col] !== v)), q),
        limit: () => q,
        maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const ORDER_ID = "zz-order-123";
const LINK = `${BASE}/dashboard/orders/${ORDER_ID}`;
const order = (deliveryMethod: string | null, lang: string) => ({
  orderId: ORDER_ID,
  orderRef: "TF-ABC123",
  total: "£34.50",
  deliveryMethod,
  lang,
});

function checkText(caseId: string, method: string, lang: string, kind: string, open: string) {
  const lines = sellerNewOrderText(order(method, lang), ["• 1× Tea"]).split("\n");
  check(
    caseId,
    `${lang} ${method} freeform`,
    lines[0] === "New paid order TF-ABC123!" &&
      lines[1] === kind &&
      lines[2] === "• 1× Tea" &&
      lines[4] === "Total: £34.50" &&
      lines.at(-1) === `${open}${LINK}` &&
      lines.at(-1)!.endsWith(`/dashboard/orders/${ORDER_ID}`),
    `${lines[1]} | ${lines.at(-1)}`,
  );
}

async function main() {
  await withCap("a", "EN collect", () =>
    checkText("a", "collect", "en", "Collection order", "Open order: "),
  );
  await withCap("b", "EN delivery", () =>
    checkText("b", "delivery", "en", "Delivery order", "Open order: "),
  );
  await withCap("c", "FR", () => {
    checkText("c", "collect", "fr", "Commande à retirer", "Ouvrir la commande : ");
    checkText("c", "delivery", "fr", "Commande à livrer", "Ouvrir la commande : ");
  });

  await withCap("d", "fallback template", async () => {
    const want = JSON.stringify({
      key: "seller_new_order",
      variables: { ref: "TF-ABC123", buyer: "+447700900123", total: "£34.50" },
    });
    const broken = { from: () => { throw new Error("lookup down"); } } as unknown as SupabaseClient;
    const cases: Array<[string, SupabaseClient, string]> = [
      ["no row", fakeClient([]), "en"],
      ["draft row", fakeClient([row("en", "draft", null)]), "en"],
      ["approved without SID", fakeClient([row("en", "approved", null)]), "en"],
      ["only EN approved for FR seller", fakeClient([row("en")]), "fr"],
      ["lookup error", broken, "en"],
    ];
    for (const [name, client, lang] of cases) {
      const got = await sellerNewOrderTemplate(client, "zz-biz", order("collect", lang), "+447700900123");
      check("d", name, JSON.stringify(got) === want, got.key);
    }
  });

  await withCap("e", "new template", async () => {
    const def = getTemplateDefinition("seller_new_order_alert");
    check(
      "e",
      "registry entry",
      def?.category === "utility" &&
        def.variables.map((v) => v.name).join(",") === "ref,kind,total,url" &&
        def.bodies.en ===
          "New paid {{2}} order {{1}} for {{3}}. Open it in your Jelillow dashboard to review and prepare it: {{4}} Thank you." &&
        def.bodies.fr ===
          "Nouvelle commande payée ({{2}}) {{1}} pour {{3}}. Ouvrez-la dans votre tableau de bord Jelillow pour la consulter et la préparer : {{4}} Merci.",
    );
    check("e", "old key removed", getTemplateDefinition("seller_new_order_link") == null);
    check("e", "fallback key kept", getTemplateDefinition("seller_new_order")?.variables.map((v) => v.name).join(",") === "ref,buyer,total");
    const client = fakeClient([row("en"), row("fr")]);
    const cases: Array<[string, string | null, string]> = [
      ["en", "collect", "collection"],
      ["en", "delivery", "delivery"],
      ["fr", "collect", "retrait"],
      ["fr", "delivery", "livraison"],
      ["en", null, "delivery"],
    ];
    for (const [lang, method, kind] of cases) {
      const got = await sellerNewOrderTemplate(client, "zz-biz", order(method, lang), "+447700900123");
      const vars = toContentVariables("seller_new_order_alert", got.variables);
      check(
        "e",
        `${lang} ${method ?? "unset"}`,
        got.key === "seller_new_order_alert" &&
          JSON.stringify(vars) ===
            JSON.stringify({ 1: "TF-ABC123", 2: kind, 3: "£34.50", 4: LINK }),
        `${got.key} ${vars["2"]}`,
      );
    }
  });

  await withCap("f", "configured base URL", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://other.example.org/";
    const url = sellerOrderUrl(ORDER_ID);
    process.env.NEXT_PUBLIC_APP_URL = BASE;
    check("f", "uses NEXT_PUBLIC_APP_URL", url === `https://other.example.org/dashboard/orders/${ORDER_ID}`, url);
    const src = readFileSync(resolve(root, "src/lib/orders/seller-new-order-alert.ts"), "utf8");
    check("f", "no hardcoded domain", !/https?:\/\/|jelillow\.com/.test(src));
    const fulfil = readFileSync(resolve(root, "src/lib/orders/fulfil-order.ts"), "utf8");
    check(
      "f",
      "fulfil-order uses the alert helpers",
      fulfil.includes("sellerNewOrderText(alert, lines)") && fulfil.includes("sellerNewOrderTemplate("),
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
