/**
 * Per-parcel courier options and seller-chosen label purchase.
 * Throwaway ZZ-TEST-PRATES-* only. Never touches herbal-tisane-shop.
 * Shippo TEST key only. Starts its own `next start` with TWILIO_DRY_RUN.
 * Run `npm run build` first.
 *
 *   npx --yes tsx scripts/verify-parcel-rates.mts
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

import { buyOrderLabels, mapShippoRate } from "../src/lib/orders/buy-order-labels.ts";
import { containsRawShippoLeak, labelCopy } from "../src/lib/orders/label-copy.ts";
import { t } from "../src/lib/i18n/index.ts";
import { packOrder } from "../src/lib/orders/pack-order.ts";
import {
  quoteParcelRates,
  toParcelRates,
  type ParcelRates,
} from "../src/lib/orders/parcel-rates.ts";
import {
  ALLOWED_CARRIER_KEYS,
  MAX_OVERSPEND_PENCE,
  chooseRate,
  normalizeCarrierKey,
  poundsToPence,
} from "../src/lib/shipping/courier-rule.ts";
import {
  createShipment,
  purchaseLabel,
  retrieveShipment,
  retrieveTransaction,
  type ShippoRate,
  type ShippoShipment,
} from "../src/lib/shippo/client.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const PORT = 3457;
const BASE = `http://localhost:${PORT}`;

for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
  const l = line.trim();
  const eq = l.indexOf("=");
  if (!l || l.startsWith("#") || eq < 0) continue;
  process.env[l.slice(0, eq)] ??= l.slice(eq + 1).replace(/^(["'])(.*)\1$/, "$2");
}
process.env.TWILIO_DRY_RUN = "true";
if (!process.env.SHIPPO_API_KEY?.trim().startsWith("shippo_test_")) {
  console.error("Abort: SHIPPO_API_KEY must be a Shippo TEST key");
  process.exit(1);
}
if (process.env.VERCEL_ENV === "production") {
  console.error("Abort: TWILIO_DRY_RUN is ignored when VERCEL_ENV=production");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const slug = `zz-test-prates-${tag}`.slice(0, 48);
const en = labelCopy("en");

const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: string[] = [];
function check(caseId: string, name: string, ok: boolean, detail = "") {
  results.push({ caseId, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
async function withCap(caseId: string, fn: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
  } catch (err) {
    check(caseId, "crashed", false, (err as Error)?.message ?? String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function api(token: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Accept-Language": "en" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}

async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await admin.from(table).insert(row).select("id").single();
  if (error) throw error;
  return data.id as string;
}
async function statusOf(orderId: string) {
  const { data } = await admin.from("orders").select("status").eq("id", orderId).single();
  return data?.status as string;
}
async function shipmentsOf(orderId: string) {
  const { data, error } = await admin
    .from("order_shipments")
    .select("parcel_index, carrier, service, label_cost_pence, shippo_shipment_id, shippo_transaction_id")
    .eq("order_id", orderId)
    .order("parcel_index");
  if (error) throw error;
  return data ?? [];
}

const signature = (p: ParcelRates) =>
  p.rates.map((r) => `${r.carrier}|${r.service}|${r.pricePence}`).join(",");

async function main() {
  let userId = "";
  let businessId = "";
  const server = spawn(
    process.execPath,
    [resolve(root, "node_modules/next/dist/bin/next"), "start", "-p", String(PORT)],
    { cwd: root, env: { ...process.env, TWILIO_DRY_RUN: "true" }, stdio: "ignore" },
  );
  try {
    for (let i = 0; ; i += 1) {
      if (await fetch(`${BASE}/login`).then((r) => r.ok, () => false)) break;
      if (i > 60) throw new Error("server did not start");
      await new Promise((r) => setTimeout(r, 500));
    }
    if (slug === PILOT_SLUG || !slug.startsWith("zz-test-prates-")) throw new Error("refusing");
    const email = `${slug}@example.com`;
    const password = `ZzPrates-${tag}!aA1`;
    const { data: user, error: uErr } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (uErr) throw uErr;
    userId = user.user.id;
    businessId = await insert("businesses", {
      owner_user_id: userId,
      name: `ZZ-TEST-PRATES-${tag}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: "+447700901001",
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_address_line1: "27 Old Gloucester Street",
      dispatch_city: "London",
      dispatch_postcode: "WC1N 3AX",
    });
    const seller = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: session, error: sErr } = await seller.auth.signInWithPassword({ email, password });
    if (sErr) throw sErr;
    const token = session.session.access_token;

    const customerId = await insert("customers", {
      business_id: businessId,
      phone_e164: "+447700901002",
      name: "ZZ-TEST-PRATES Buyer",
      preferred_language: "en",
    });
    const productId = await insert("products", {
      business_id: businessId,
      name: `ZZ Rates Tea ${tag}`,
      price_pence: 1500,
      active: true,
      size_class: "small",
    });
    const variantId = await insert("product_variants", {
      product_id: productId,
      business_id: businessId,
      label: "default",
      track_inventory: false,
      stock_quantity: 0,
      reserved_quantity: 0,
      weight_grams: 500,
    });
    const small = { size: "small", weightGrams: 500, units: 1 };
    const order = async (parcels = [small], packed = true) => {
      const id = await insert("orders", {
        business_id: businessId,
        customer_id: customerId,
        order_ref: `TF-PR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
        status: "PAID",
        total_pence: 1500,
        refunded_amount_pence: 0,
        channel: "storefront",
        delivery_method: "delivery",
        delivery_service: "standard",
        delivery_fee_pence: 449 * parcels.length,
        delivery_courier_cost_pence: 285 * parcels.length,
        delivery_parcels: parcels,
        packed_at: packed ? new Date().toISOString() : null,
        packed_parcels: packed ? parcels : null,
        shipping_address: { line1: "10 Downing Street", city: "London", postcode: "SW1A 2AA", country: "GB" },
      });
      await insert("order_items", {
        order_id: id,
        business_id: businessId,
        product_variant_id: variantId,
        quantity: 1,
        unit_price_pence: 1500,
      });
      return id;
    };

    const first = await order([small], false);
    let firstQuote: ParcelRates | undefined;
    let raw: ShippoShipment | undefined;

    await withCap("a", async () => {
      const q = await quoteParcelRates(seller, first, {
        createShipment: async (p) => (raw = await createShipment(p)),
      });
      firstQuote = q.parcels[0];
      const rates = firstQuote?.rates ?? [];
      check("a", "unpacked order quotes delivery_parcels", q.parcels.length === 1 && firstQuote?.weightGrams === 500);
      check("a", "1 to 10 rates", rates.length > 0 && rates.length <= 10, `got ${rates.length}`);
      check("a", "sorted by price", rates.every((r, i) => i === 0 || rates[i - 1]!.pricePence <= r.pricePence));
      check(
        "a",
        "fields and flags present",
        rates.every(
          (r) =>
            r.objectId && r.carrier && r.service && Number.isInteger(r.pricePence) &&
            "estimatedDays" in r &&
            [r.allowedCarrier, r.withinAllowance, r.autoPick].every((f) => typeof f === "boolean"),
        ),
        signature(firstQuote!),
      );
      const many = Array.from({ length: 14 }, (_, i) => ({
        object_id: `r${i}`, amount: `${i + 1}.00`, currency: "GBP", provider: "Evri", estimated_days: 2,
      })) as ShippoRate[];
      check("a", "capped at 10", toParcelRates({ rates: many, service: "standard", quotedCourierCostPence: 285 }).length === 10);
      const route = await api(token, `/api/orders/${first}/parcel-rates`);
      check("a", "parcel-rates route", route.status === 200 && route.json.parcels?.[0]?.rates?.length > 0, `status ${route.status}`);
      const anon = await fetch(`${BASE}/api/orders/${first}/parcel-rates`, { method: "POST" });
      check("a", "route requires auth", anon.status === 401, `status ${anon.status}`);
    });

    await withCap("b", async () => {
      await packOrder({ supabase: seller, orderId: first, parcels: [{ size: "medium", weightGrams: 5000 }] });
      const q = (await quoteParcelRates(seller, first)).parcels[0]!;
      check("b", "uses packed parcel", q.size === "medium" && q.weightGrams === 5000);
      check("b", "different rates after re-pack", signature(q) !== signature(firstQuote!), signature(q));
      await packOrder({ supabase: seller, orderId: first, parcels: [{ size: "small", weightGrams: 500 }] });
    });

    const two = await order([small, { size: "small", weightGrams: 450, units: 1 }]);
    await withCap("c", async () => {
      const q = (await quoteParcelRates(seller, two)).parcels;
      const ids0 = new Set(q[0]?.rates.map((r) => r.objectId));
      check(
        "c",
        "one list per parcel",
        q.length === 2 && q[0]!.parcelIndex === 0 && q[1]!.parcelIndex === 1 && q[1]!.weightGrams === 450,
      );
      check("c", "independent rate ids", q[1]!.rates.length > 0 && q[1]!.rates.every((r) => !ids0.has(r.objectId)));
    });

    await withCap("d", async () => {
      const inputs = (raw?.rates ?? []).map(mapShippoRate);
      const chosen = chooseRate({ rates: inputs, service: "standard", quotedCourierCostPence: 285 });
      const picks = firstQuote!.rates.filter((r) => r.autoPick).map((r) => r.objectId);
      check("d", "auto-pick matches chooseRate", chosen.ok ? picks.length === 1 && picks[0] === chosen.rate.objectId : picks.length === 0);
      check(
        "d",
        "withinAllowance and allowedCarrier match",
        firstQuote!.rates.every(
          (r) =>
            r.withinAllowance === (r.pricePence <= 285 + MAX_OVERSPEND_PENCE) &&
            r.allowedCarrier === (ALLOWED_CARRIER_KEYS as readonly string[]).includes(normalizeCarrierKey(r.carrier)),
        ),
      );
      const fixture = [
        { object_id: "x1", amount: "2.00", currency: "GBP", provider: "USPS", estimated_days: 2 },
        { object_id: "x2", amount: "4.35", currency: "GBP", provider: "Evri", estimated_days: 2 },
        { object_id: "x3", amount: "4.36", currency: "GBP", provider: "DPD UK", estimated_days: 1 },
      ] as ShippoRate[];
      const f = toParcelRates({ rates: fixture, service: "standard", quotedCourierCostPence: 285 });
      check(
        "d",
        "fixture flags",
        !f[0]!.allowedCarrier && !f[0]!.autoPick && f[1]!.autoPick && f[1]!.withinAllowance && !f[2]!.withinAllowance,
      );
      const none = toParcelRates({ rates: fixture, service: "standard", quotedCourierCostPence: 0 });
      check("d", "no auto-pick when chooseRate fails", none.every((r) => !r.autoPick));
    });

    await withCap("e", async () => {
      const q = (await api(token, `/api/orders/${first}/parcel-rates`)).json.parcels[0] as ParcelRates;
      const over = q.rates.find((r) => !r.withinAllowance);
      check("e", "over-allowance option available", Boolean(over));
      if (over) {
        const bad = await api(token, `/api/orders/${first}/labels`, {
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
        });
        check(
          "e",
          "over-allowance rejected",
          bad.status === 400 && bad.json.message === en.choiceOverAllowance && (await statusOf(first)) === "PAID" && (await shipmentsOf(first)).length === 0,
          String(bad.json.message),
        );
      }
      const foreign = await api(token, `/api/orders/${two}/labels`, {
        rateChoices: [
          { parcelIndex: 0, rateObjectId: q.rates[0]!.objectId },
          { parcelIndex: 1, rateObjectId: q.rates[0]!.objectId },
        ],
      });
      check("e", "rate from another order rejected", foreign.status === 400 && foreign.json.message === en.choiceInvalid, String(foreign.json.message));
      const malformed = await api(token, `/api/orders/${first}/labels`, { rateChoices: "x" });
      check("e", "malformed rateChoices rejected", malformed.status === 400 && malformed.json.message === en.choiceInvalid);

      const allowed = q.rates.filter((r) => r.withinAllowance);
      const pick = allowed.find((r) => !r.autoPick) ?? allowed[0]!;
      const ok = await api(token, `/api/orders/${first}/labels`, {
        rateChoices: [{ parcelIndex: 0, rateObjectId: pick.objectId }],
      });
      const ships = await shipmentsOf(first);
      check("e", "chosen rate bought and dispatched", ok.status === 200 && (await statusOf(first)) === "DISPATCHED", `status ${ok.status} ${ok.json.message ?? ""}`);
      const tx = ships[0] ? await retrieveTransaction(ships[0].shippo_transaction_id as string) : null;
      const txRate = typeof tx?.rate === "string" ? tx.rate : tx?.rate?.object_id;
      check(
        "e",
        "exact chosen rate purchased",
        txRate === pick.objectId && ships[0]?.label_cost_pence === pick.pricePence && tx?.test === true,
        `${pick.carrier} ${pick.service} ${pick.pricePence}p autoPick=${pick.autoPick}`,
      );

      const q2 = (await quoteParcelRates(seller, two)).parcels;
      let calls = 0;
      const partial = await buyOrderLabels({
        supabase: seller,
        orderId: two,
        rateChoices: q2.map((p) => ({ parcelIndex: p.parcelIndex, rateObjectId: p.rates.find((r) => r.withinAllowance)!.objectId })),
        deps: {
          purchaseLabel: async (id, opts) => {
            calls += 1;
            if (calls === 2) throw new Error("simulated parcel 2 failure");
            return purchaseLabel(id, opts);
          },
        },
      });
      check(
        "e",
        "later failure keeps earlier label and stays PAID",
        !partial.ok && partial.bought === 1 && (await statusOf(two)) === "PAID" && (await shipmentsOf(two)).length === 1,
      );
      const again = (await quoteParcelRates(seller, two)).parcels;
      check("e", "re-quote marks bought parcel", again[0]!.alreadyBought && !again[1]!.alreadyBought);
      const rest = await api(token, `/api/orders/${two}/labels`, {
        rateChoices: [{ parcelIndex: 1, rateObjectId: again[1]!.rates.find((r) => r.withinAllowance)!.objectId }],
      });
      check("e", "remaining parcel finishes dispatch", rest.status === 200 && (await statusOf(two)) === "DISPATCHED", String(rest.json.message ?? ""));
    });

    await withCap("f", async () => {
      const auto = await order();
      const res = await api(token, `/api/orders/${auto}/labels`, {});
      const ships = await shipmentsOf(auto);
      check("f", "no rateChoices buys and dispatches", res.status === 200 && (await statusOf(auto)) === "DISPATCHED", String(res.json.message ?? ""));
      if (ships[0]) {
        const shipment = await retrieveShipment(ships[0].shippo_shipment_id as string);
        const chosen = chooseRate({ rates: (shipment.rates ?? []).map(mapShippoRate), service: "standard", quotedCourierCostPence: 285 });
        check(
          "f",
          "auto-pick rate used",
          chosen.ok && ships[0].label_cost_pence === poundsToPence(chosen.rate.amount) && ships[0].carrier === chosen.rate.carrier && !shipment.metadata,
        );
      }
      const empty = await order();
      const res2 = await api(token, `/api/orders/${empty}/labels`);
      check("f", "empty body still works", res2.status === 200, String(res2.json.message ?? ""));
      const cron = readFileSync(resolve(root, "src/lib/cron/auto-labels.ts"), "utf8");
      check("f", "auto-label schedule passes no rateChoices", !cron.includes("rateChoices"));
    });

    await withCap("g", async () => {
      const read = (p: string) => readFileSync(resolve(root, p), "utf8");
      const actions = read("src/app/dashboard/orders/[orderId]/order-actions.tsx");
      const card = read("src/app/dashboard/orders/[orderId]/packing-card.tsx");
      const table = read("src/app/dashboard/orders/orders-table.tsx");
      check("g", "no id=dispatch form", !actions.includes('id="dispatch"'));
      check("g", "old form excludes delivery orders", actions.includes('deliveryMethod !== "delivery"'));
      check("g", "no #dispatch link", !card.includes("#dispatch") && !table.includes("#dispatch"));
      check("g", "packing card quotes and sends choices", card.includes("/parcel-rates") && card.includes("rateChoices"));
      check("g", "EN and FR copy", en.pickAnother === "Pick another option above and try again" && labelCopy("fr").overAllowance === "Coûte plus que les frais de livraison payés par l'acheteur");
      const plain = t("parcel.no_courier_quote", "en", { size: "Large", weight: 15000 });
      const raw = "Shippo returned object_id shippo_test_rate";
      check("g", "plain no-quote sentence is not treated as a leak", !containsRawShippoLeak(plain) && card.includes("parcel.no_courier_quote"));
      check("g", "raw Shippo text stays hidden", containsRawShippoLeak(raw) && card.includes("containsRawShippoLeak"));
      check("g", "FR no-quote sentence", t("parcel.no_courier_quote", "fr", { size: "Grand", weight: 15000 }).includes("Aucun transporteur"));
    });
  } catch (err) {
    check("setup", "crashed", false, (err as Error)?.message ?? String(err));
  } finally {
    server.kill();
    if (businessId) {
      for (const table of ["order_shipments", "order_status_history", "order_items", "orders", "pending_replays", "messages", "customers", "product_variants", "products"]) {
        const { error } = await admin.from(table).delete().eq("business_id", businessId);
        if (error) console.error(`cleanup ${table}: ${error.message}`);
      }
      const { error } = await admin.from("businesses").delete().eq("id", businessId).eq("slug", slug);
      if (error) check("cleanup", "delete shop", false, error.message);
    }
    if (userId) await admin.auth.admin.deleteUser(userId);
    const { data: left } = await admin.from("businesses").select("id").eq("slug", slug);
    check("cleanup", "throwaway shop removed", (left ?? []).length === 0);
    console.log("");
    for (const caseId of [...new Set(results.map((r) => r.caseId))]) {
      const rows = results.filter((r) => r.caseId === caseId);
      const passed = rows.filter((r) => r.ok).length;
      console.log(`CASE ${caseId}: passed=${passed} failed=${rows.length - passed} skipped=${skipped.filter((s) => s === caseId).length}`);
    }
    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`);
    process.exit(failed || skipped.length ? 1 : 0);
  }
}

await main();
