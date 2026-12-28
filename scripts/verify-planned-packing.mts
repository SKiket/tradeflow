/**
 * Planned packing: "Packed as planned", bigger-package exception, and
 * allowance exemption for parcels packed as planned.
 * Throwaway ZZ-TEST-PLANPK-* only. Never touches herbal-tisane-shop.
 * Shippo TEST key only. Starts its own `next start` with TWILIO_DRY_RUN.
 * Run `npm run build` first.
 *
 *   npx --yes tsx scripts/verify-planned-packing.mts
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { PackingCard } from "../src/app/dashboard/orders/[orderId]/packing-card.tsx";
import { runAutoLabels } from "../src/lib/cron/auto-labels.ts";
import { buyAllOrderLabels, buyLabelsForOrder } from "../src/lib/orders/buy-labels.ts";
import {
  buyOrderLabels,
  mapShippoRate,
  type BuyOrderLabelsDeps,
} from "../src/lib/orders/buy-order-labels.ts";
import { labelCopy } from "../src/lib/orders/label-copy.ts";
import { packCopy } from "../src/lib/orders/pack-copy.ts";
import { packAll, parcelsFromQuote, sizesFromPlan } from "../src/lib/orders/pack-order.ts";
import { quoteParcelRates } from "../src/lib/orders/parcel-rates.ts";
import { chooseRate, poundsToPence } from "../src/lib/shipping/courier-rule.ts";
import {
  createShipment,
  retrieveRate,
  retrieveShipment,
  type ShippoRate,
  type ShippoShipment,
} from "../src/lib/shippo/client.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const PORT = 3458;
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
const slug = `zz-test-planpk-${tag}`.slice(0, 48);
const en = packCopy("en");
const fr = packCopy("fr");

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

async function api(token: string, path: string, body?: unknown, lang = "en") {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Accept-Language": lang },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await admin.from(table).insert(row).select("id").single();
  if (error) throw error;
  return data.id as string;
}
async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select("status, delivery_parcels, packed_at, packed_parcels")
    .eq("id", orderId)
    .single();
  if (error) throw error;
  return data;
}
async function shipmentsOf(orderId: string) {
  const { data, error } = await admin
    .from("order_shipments")
    .select("parcel_index, label_cost_pence, size_class, weight_grams")
    .eq("order_id", orderId)
    .order("parcel_index");
  if (error) throw error;
  return data ?? [];
}
const same = (a: unknown, b: unknown) => isDeepStrictEqual(a, b);

/** Real Shippo TEST shipment whose rates are shifted so the cheapest suitable one costs `cheapestPence`. */
function inflated(cheapestPence: number) {
  const shifts = new Map<string, number>();
  const shiftFor = (shipment: ShippoShipment) => {
    const id = shipment.object_id!;
    if (!shifts.has(id)) {
      const chosen = chooseRate({
        rates: (shipment.rates ?? []).map(mapShippoRate),
        service: "standard",
        quotedCourierCostPence: 0,
        ignoreAllowance: true,
      });
      if (!chosen.ok) throw new Error(`no suitable rate: ${chosen.reason}`);
      shifts.set(id, cheapestPence - poundsToPence(chosen.rate.amount)!);
    }
    return shifts.get(id)!;
  };
  const bump = (rate: ShippoRate, by: number): ShippoRate => ({
    ...rate,
    amount: ((poundsToPence(rate.amount)! + by) / 100).toFixed(2),
  });
  const shiftShipment = (s: ShippoShipment): ShippoShipment => {
    const by = shiftFor(s);
    return { ...s, rates: (s.rates ?? []).map((r) => bump(r, by)) };
  };
  const sentry: Array<{ message: string; context: any }> = [];
  const deps: BuyOrderLabelsDeps = {
    createShipment: async (p) => shiftShipment(await createShipment(p)),
    retrieveShipment: async (id) => shiftShipment(await retrieveShipment(id)),
    retrieveRate: async (id) => {
      const rate = await retrieveRate(id);
      return bump(rate, shiftFor(await retrieveShipment(rate.shipment!)));
    },
    captureMessage: ((message: string, context: unknown) => {
      sentry.push({ message, context });
      return "stub";
    }) as BuyOrderLabelsDeps["captureMessage"],
  };
  return { deps, sentry };
}

async function captureWarnings<T>(fn: () => Promise<T>) {
  const warnings: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
    original(...args);
  };
  try {
    const value = await fn();
    return { value, warnings: warnings.filter((w) => String(w[0]).includes("over allowance")) };
  } finally {
    console.warn = original;
  }
}

function renderCard(orderId: string, quotedParcels: NonNullable<ReturnType<typeof parcelsFromQuote>>, lang: "en" | "fr") {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as any;
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: router },
      createElement(PackingCard, { orderId, lang, quotedParcels, packedAt: null, packedParcels: null, packedOnLabel: null }),
    ),
  );
}
const textOf = (html: string) =>
  html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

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
    if (slug === PILOT_SLUG || !slug.startsWith("zz-test-planpk-")) throw new Error("refusing");
    const email = `${slug}@example.com`;
    const password = `ZzPlanpk-${tag}!aA1`;
    const { data: user, error: uErr } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (uErr) throw uErr;
    userId = user.user.id;
    businessId = await insert("businesses", {
      owner_user_id: userId,
      name: `ZZ-TEST-PLANPK-${tag}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: "+447700902001",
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
      phone_e164: "+447700902002",
      name: "ZZ-TEST-PLANPK Buyer",
      preferred_language: "en",
    });
    const productId = await insert("products", {
      business_id: businessId,
      name: `ZZ Plan Tea ${tag}`,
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
    const order = async (parcels = [small], packed: unknown = null) => {
      const id = await insert("orders", {
        business_id: businessId,
        customer_id: customerId,
        order_ref: `TF-PP${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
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
        packed_parcels: packed,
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

    const plan = [small, { size: "medium", weightGrams: 1200, units: 2 }];
    const planned = await order(plan);

    await withCap("a", async () => {
      const view = parcelsFromQuote((await readOrder(planned)).delivery_parcels)!;
      check("a", "view data equals delivery_parcels", same(view, plan));
      const html = renderCard(planned, view, "en");
      const text = textOf(html);
      check("a", "planned parcels shown", text.includes("Parcel 1: Small · 500 g") && text.includes("Parcel 2: Medium · 1200 g"), text);
      check("a", "no editable fields", !/<(input|select|textarea)\b/.test(html));
      check("a", "Packed as planned and exception link", text.includes("Packed as planned") && text.includes("Doesn't fit? Use a bigger package"));
      check("a", "no add/remove or Mark packed", !text.includes(en.addParcel) && !text.includes(en.markPacked));
      const frText = textOf(renderCard(planned, view, "fr"));
      check("a", "FR copy", frText.includes("Emballé comme prévu") && frText.includes("Ne rentre pas ? Utiliser un colis plus grand"));
      check("a", "helper text EN + FR", en.biggerHelp.startsWith("Bigger packages can cost more.") && fr.biggerHelp.length > 0 && fr.biggerHelp !== en.biggerHelp);
      check("a", "sizes offered from plan upward", same(sizesFromPlan("medium"), ["medium", "large"]));
    });

    await withCap("b", async () => {
      const card = readFileSync(resolve(root, "src/app/dashboard/orders/[orderId]/packing-card.tsx"), "utf8");
      check("b", "button uses the plan path of the pack API", card.includes("markPacked(true)") && card.includes("parcels ? { parcels } : {}"));
      const res = await api(token, `/api/orders/${planned}/pack`, {});
      const row = await readOrder(planned);
      check("b", "pack API succeeds", res.status === 200 && Boolean(row.packed_at), `status ${res.status}`);
      check("b", "packed_parcels identical to delivery_parcels", same(row.packed_parcels, row.delivery_parcels), JSON.stringify(row.packed_parcels));
    });

    await withCap("c", async () => {
      const id = await order();
      const path = `/api/orders/${id}/pack`;
      const smaller = await api(token, path, { parcels: [{ size: "letter", weightGrams: 500 }] });
      check("c", "smaller size rejected", smaller.status === 400 && smaller.json.error === "Parcel 1 must be Small or larger.", String(smaller.json.error));
      const count = await api(token, path, { parcels: [small, small] });
      check("c", "different count rejected", count.status === 400 && count.json.error === "This order must be packed in 1 parcel, as planned.", String(count.json.error));
      const heavy = await api(token, path, { parcels: [{ size: "medium", weightGrams: 5001 }] });
      check("c", "weight above size max rejected", heavy.status === 400 && /at most 5000 g/.test(heavy.json.error), String(heavy.json.error));
      const zero = await api(token, path, { parcels: [{ size: "medium", weightGrams: 0 }] });
      check("c", "weight below 1 g rejected", zero.status === 400, String(zero.json.error));
      const frErr = await api(token, path, { parcels: [{ size: "letter", weightGrams: 500 }] }, "fr");
      check("c", "FR rejection message", frErr.json.error === "Colis 1 doit être de taille Petit ou plus grande.", String(frErr.json.error));
      check("c", "rejections leave order unpacked", (await readOrder(id)).packed_at === null);
      const bigger = await api(token, path, { parcels: [{ size: "medium", weightGrams: 900 }] });
      check("c", "bigger size accepted", bigger.status === 200 && same((await readOrder(id)).packed_parcels, [{ size: "medium", weightGrams: 900 }]), `status ${bigger.status}`);
    });

    await withCap("d", async () => {
      const id = await order([small], [small]);
      const { deps, sentry } = inflated(585);
      const q = (await quoteParcelRates(seller, id, { createShipment: deps.createShipment })).parcels[0]!;
      const pick = q.rates.find((r) => r.autoPick);
      check("d", "over-allowance option enabled in UI data", pick?.pricePence === 585 && pick.withinAllowance, JSON.stringify(pick));
      const pricier = q.rates.find((r) => r.pricePence > 585);
      if (pricier) {
        const other = await buyLabelsForOrder({ supabase: seller, orderId: id, lang: "en", rateChoices: [{ parcelIndex: 0, rateObjectId: pricier.objectId }], deps });
        check("d", "only the cheapest suitable rate is exempt", !other.ok && !pricier.withinAllowance);
      }
      const { value, warnings } = await captureWarnings(() =>
        buyLabelsForOrder({ supabase: seller, orderId: id, lang: "en", rateChoices: [{ parcelIndex: 0, rateObjectId: pick!.objectId }], deps }),
      );
      check("d", "purchase succeeds above quoted+150p", value.ok && (await readOrder(id)).status === "DISPATCHED", String(value.message ?? ""));
      check("d", "warn logged with details", warnings.length === 1 && same(warnings[0]![1], { orderId: id, parcelIndex: 0, quotedPence: 285, actualPence: 585 }));
      check("d", "no Sentry at 300p overspend", sentry.length === 0);

      const big = await order([small], [small]);
      const bigDeps = inflated(900);
      const second = await captureWarnings(() => buyLabelsForOrder({ supabase: seller, orderId: big, lang: "en", deps: bigDeps.deps }));
      check("d", "auto-picked purchase succeeds above 500p overspend", second.value.ok && (await shipmentsOf(big))[0]?.label_cost_pence === 900, String(second.value.message ?? ""));
      check("d", "warn logged", second.warnings.length === 1);
      check(
        "d",
        "Sentry called above 500p overspend",
        bigDeps.sentry.length === 1 && bigDeps.sentry[0]!.context.extra.orderId === big && bigDeps.sentry[0]!.context.extra.actualPence === 900,
      );
    });

    await withCap("e", async () => {
      const id = await order([small], [{ size: "medium", weightGrams: 500 }]);
      const { deps, sentry } = inflated(585);
      const q = (await quoteParcelRates(seller, id, { createShipment: deps.createShipment })).parcels[0]!;
      check("e", "over-allowance options disabled", q.rates.every((r) => r.pricePence <= 435 || (!r.withinAllowance && !r.autoPick)));
      const over = q.rates.find((r) => r.pricePence === 585)!;
      const { value, warnings } = await captureWarnings(() =>
        buyLabelsForOrder({ supabase: seller, orderId: id, lang: "en", rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }], deps }),
      );
      check("e", "exception-path choice rejected", !value.ok && value.message === labelCopy("en").choiceOverAllowance, String(value.message));
      const auto = await buyLabelsForOrder({ supabase: seller, orderId: id, lang: "en", deps });
      check("e", "exception-path auto-pick rejected", !auto.ok && (await shipmentsOf(id)).length === 0, String(auto.message));
      check("e", "no overspend reporting", warnings.length === 0 && sentry.length === 0);
    });

    await withCap("f", async () => {
      const bulk = await order(plan);
      const res = await packAll({ supabase: seller, orderIds: [bulk] });
      const row = await readOrder(bulk);
      check("f", "Mark all packed stores the plan", res.ok && res.packed === 1 && same(row.packed_parcels, row.delivery_parcels));

      const seen: boolean[] = [];
      const spy: typeof buyOrderLabels = (p) => {
        seen.push(Boolean(p.absorbPlannedOverspend));
        return buyOrderLabels(p);
      };
      const capped = await order([small], [small]);
      const blocked = await buyAllOrderLabels({ supabase: seller, orderIds: [capped], lang: "en", deps: inflated(585).deps, buyOne: spy });
      check("f", "Buy all labels keeps the allowance cap", blocked.totals.failed === 1 && (await shipmentsOf(capped)).length === 0);
      const bought = await buyAllOrderLabels({ supabase: seller, orderIds: [capped], lang: "en", buyOne: spy });
      const ship = (await shipmentsOf(capped))[0];
      check("f", "Buy all labels buys the planned parcel", bought.totals.bought === 1 && ship?.size_class === "small" && ship.weight_grams === 500);

      await admin.from("orders").update({ packed_at: null, packed_parcels: null }).eq("business_id", businessId).eq("status", "PAID");
      await admin.from("businesses").update({ auto_labels_enabled: true }).eq("id", businessId);
      const autoId = await order([small], [small]);
      const now = new Date("2026-07-15T15:00:00.000Z");
      const cronBlocked = await runAutoLabels(admin, { now, businessIds: [businessId], deps: inflated(585).deps, buyOne: spy });
      check("f", "auto-label schedule keeps the allowance cap", cronBlocked.ordersTried === 1 && cronBlocked.ordersBought === 0, JSON.stringify(cronBlocked));
      await admin.from("orders").update({ label_auto_failure: null }).eq("id", autoId);
      const cron = await runAutoLabels(admin, { now, businessIds: [businessId], buyOne: spy });
      check("f", "auto-label schedule buys the planned parcel", cron.ordersBought === 1 && (await readOrder(autoId)).status === "DISPATCHED", JSON.stringify(cron));
      check("f", "bulk and schedule never enable the exemption", seen.length === 4 && seen.every((v) => !v));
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
