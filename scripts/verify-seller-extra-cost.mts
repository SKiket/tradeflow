/**
 * Seller extra label cost for a bigger package above the allowance.
 * Throwaway ZZ-TEST-XTRACOST-* only. Never touches herbal-tisane-shop.
 * Stripe TEST and Shippo TEST only. Starts its own `next start` with TWILIO_DRY_RUN.
 * Creates a throwaway Stripe TEST connected account and real test transfers.
 * Only the forced reversal failure is stubbed.
 * Run `npm run build` first.
 *
 *   npx --yes tsx scripts/verify-seller-extra-cost.mts
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";

import { buyLabelsForOrder } from "../src/lib/orders/buy-labels.ts";
import { buyOrderLabels, mapShippoRate, type BuyOrderLabelsDeps } from "../src/lib/orders/buy-order-labels.ts";
import { labelCopy } from "../src/lib/orders/label-copy.ts";
import { quoteParcelRates } from "../src/lib/orders/parcel-rates.ts";
import { findPaymentIntentTransferId } from "../src/lib/orders/refund-order.ts";
import { extraPence, recoverSellerExtraLabelCost } from "../src/lib/orders/seller-extra-cost.ts";
import { refundSellerReversalPence } from "../src/lib/orders/seller-payout.ts";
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
const PORT = 3459;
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
if (!process.env.STRIPE_SECRET_KEY?.trim().startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}
if (process.env.VERCEL_ENV === "production") {
  console.error("Abort: TWILIO_DRY_RUN is ignored when VERCEL_ENV=production");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const slug = `zz-test-xtracost-${tag}`.slice(0, 48);

const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: string[] = [];
function check(caseId: string, name: string, ok: boolean, detail = "") {
  results.push({ caseId, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(caseId: string, why: string) {
  skipped.push(caseId);
  console.log(`SKIP  ${caseId} ${why}`);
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

async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await admin.from(table).insert(row).select("id").single();
  if (error) throw error;
  return data.id as string;
}
async function readOrder(orderId: string, columnsReady: boolean) {
  const { data, error } = await admin
    .from("orders")
    .select(
      columnsReady
        ? "status, packed_parcels, seller_extra_label_cost_pence, seller_extra_recovered_pence, seller_extra_recovery_error"
        : "status, packed_parcels",
    )
    .eq("id", orderId)
    .single();
  if (error) throw error;
  return data as any;
}
async function shipmentCount(orderId: string) {
  const { data, error } = await admin.from("order_shipments").select("id").eq("order_id", orderId);
  if (error) throw error;
  return (data ?? []).length;
}

/** Real Shippo TEST rates shifted so the cheapest suitable rate costs `cheapestPence`. */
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
  const deps: BuyOrderLabelsDeps = {
    createShipment: async (p) => shiftShipment(await createShipment(p)),
    retrieveShipment: async (id) => shiftShipment(await retrieveShipment(id)),
    retrieveRate: async (id) => {
      const rate = await retrieveRate(id);
      return bump(rate, shiftFor(await retrieveShipment(rate.shipment!)));
    },
  };
  return deps;
}

function sentryStub() {
  const sentry: unknown[] = [];
  const deps: BuyOrderLabelsDeps = {
    captureMessage: ((message: string, context: unknown) => {
      sentry.push({ message, context });
      return "stub";
    }) as BuyOrderLabelsDeps["captureMessage"],
  };
  return { deps, sentry };
}

async function main() {
  let userId = "";
  let businessId = "";
  let accountId = "";
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: "2026-06-24.dahlia" });
  const server = spawn(
    process.execPath,
    [resolve(root, "node_modules/next/dist/bin/next"), "start", "-p", String(PORT)],
    { cwd: root, env: { ...process.env, TWILIO_DRY_RUN: "true" }, stdio: "ignore" },
  );
  try {
    await withCap("a", async () => {
      check("a", "planned parcel = 0", extraPence({ asPlanned: true, labelPricePence: 900, quotedCourierCostPence: 285 }) === 0);
      check("a", "changed parcel under allowance = 0", extraPence({ asPlanned: false, labelPricePence: 435, quotedCourierCostPence: 285 }) === 0);
      check("a", "over allowance = price - (quoted + 150)", extraPence({ asPlanned: false, labelPricePence: 585, quotedCourierCostPence: 285 }) === 150);
      const two =
        extraPence({ asPlanned: false, labelPricePence: 500, quotedCourierCostPence: 285 }) +
        extraPence({ asPlanned: true, labelPricePence: 900, quotedCourierCostPence: 285 });
      check("a", "two-parcel sum", two === 65, String(two));
    });

    for (let i = 0; ; i += 1) {
      if (await fetch(`${BASE}/login`).then((r) => r.ok, () => false)) break;
      if (i > 60) throw new Error("server did not start");
      await new Promise((r) => setTimeout(r, 500));
    }
    if (slug === PILOT_SLUG || !slug.startsWith("zz-test-xtracost-")) throw new Error("refusing");

    const probe = await admin.from("orders").select("seller_extra_label_cost_pence").limit(1);
    const columnsReady = !probe.error;
    console.log(columnsReady ? "columns present" : "columns missing — charge path stays as today");

    const email = `${slug}@example.com`;
    const password = `ZzXtra-${tag}!aA1`;
    const { data: user, error: uErr } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (uErr) throw uErr;
    userId = user.user.id;
    businessId = await insert("businesses", {
      owner_user_id: userId,
      name: `ZZ-TEST-XTRACOST-${tag}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: "+447700904001",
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
    const customerId = await insert("customers", {
      business_id: businessId,
      phone_e164: "+447700904002",
      name: "ZZ-TEST-XTRACOST Buyer",
      preferred_language: "en",
    });
    const productId = await insert("products", {
      business_id: businessId,
      name: `ZZ Extra Tea ${tag}`,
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

    const account = await stripe.accounts.create({
      type: "custom",
      country: "GB",
      email: `${slug}@example.com`,
      business_type: "individual",
      capabilities: { transfers: { requested: true } },
      business_profile: { mcc: "5734", product_description: "Jelillow test seller", url: "https://jelillow.com" },
      individual: {
        first_name: "Test",
        last_name: "Seller",
        email: `${slug}@example.com`,
        phone: "+447700904001",
        dob: { day: 1, month: 1, year: 1990 },
        address: { line1: "10 Downing Street", city: "London", postal_code: "SW1A 2AA", country: "GB" },
      },
      external_account: {
        object: "bank_account",
        country: "GB",
        currency: "gbp",
        account_holder_name: "Test Seller",
        account_holder_type: "individual",
        routing_number: "108800",
        account_number: "00012345",
      },
      tos_acceptance: { date: Math.floor(Date.now() / 1000), ip: "127.0.0.1" },
    });
    accountId = account.id;
    let transfers = account.capabilities?.transfers;
    for (let i = 0; i < 20 && transfers !== "active"; i += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      transfers = (await stripe.accounts.retrieve(accountId)).capabilities?.transfers;
    }
    if (transfers !== "active") throw new Error(`connected account transfers ${transfers}`);
    console.log(`stripe test account ${accountId}`);

    const paidTransfer = async (amount: number) => {
      const pi = await stripe.paymentIntents.create({
        amount: Math.max(amount + 500, 2000),
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: "never" },
        transfer_data: { destination: accountId, amount },
      });
      if (pi.status !== "succeeded") throw new Error(`payment intent ${pi.status}`);
      return pi.id;
    };
    const reversalsOf = async (paymentIntentId: string) => {
      const transferId = await findPaymentIntentTransferId(stripe, paymentIntentId);
      if (!transferId) throw new Error("no transfer on payment intent");
      const listed = await stripe.transfers.listReversals(transferId, { limit: 10 });
      return listed.data;
    };

    const planned = { size: "small", weightGrams: 500, units: 1 };
    const bigger = { size: "medium", weightGrams: 500 };
    const order = async (opts: { transfer: number | null; packed?: unknown; paymentIntentId?: string }) => {
      const id = await insert("orders", {
        business_id: businessId,
        customer_id: customerId,
        order_ref: `TF-XC${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
        status: "PAID",
        total_pence: 1500,
        refunded_amount_pence: 0,
        channel: "storefront",
        delivery_method: "delivery",
        delivery_service: "standard",
        delivery_fee_pence: 449,
        delivery_courier_cost_pence: 285,
        delivery_parcels: [planned],
        packed_at: new Date().toISOString(),
        packed_parcels: opts.packed ?? [bigger],
        seller_transfer_pence: opts.transfer,
        stripe_payment_intent_id: opts.paymentIntentId ?? null,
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

    const overChoice = async (orderId: string, deps: BuyOrderLabelsDeps) => {
      const q = (await quoteParcelRates(seller, orderId, { createShipment: deps.createShipment })).parcels[0]!;
      const over = q.rates.find((r) => r.pricePence === 585) ?? q.rates.find((r) => !r.withinAllowance);
      if (!over) throw new Error("no over-allowance rate");
      return { q, over, extra: extraPence({ asPlanned: false, labelPricePence: over.pricePence, quotedCourierCostPence: 285 }) };
    };

    if (!columnsReady) {
      skip("b", "needs seller extra columns");
      skip("d", "needs seller extra columns");
      skip("e", "needs seller extra columns");
      skip("f", "needs seller extra columns");
    } else {
      await withCap("b", async () => {
        const paymentIntentId = await paidTransfer(1200);
        const id = await order({ transfer: 1200, paymentIntentId });
        const deps = { ...inflated(585), ...sentryStub().deps };
        const { over, extra } = await overChoice(id, deps);
        check("b", "quote shows the extra", over.extraPence === extra && extra > 0, `${over.extraPence}`);
        const none = await buyLabelsForOrder({
          supabase: seller, orderId: id, lang: "en",
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
          deps,
        });
        check("b", "no confirmation rejected", !none.ok && none.message === labelCopy("en").extraConfirmRequired, String(none.message));
        const wrong = await buyLabelsForOrder({
          supabase: seller, orderId: id, lang: "en",
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
          confirmExtraPence: extra + 1,
          deps,
        });
        check("b", "wrong confirmExtraPence rejected", !wrong.ok && wrong.message === labelCopy("en").extraConfirmMismatch, String(wrong.message));
        check("b", "rejections bought nothing", (await shipmentCount(id)) === 0 && (await readOrder(id, true)).status === "PAID");
        const ok = await buyLabelsForOrder({
          supabase: seller, orderId: id, lang: "en",
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
          confirmExtraPence: extra,
          deps,
        });
        check("b", "right confirmation accepted", ok.ok && (await readOrder(id, true)).status === "DISPATCHED", String(ok.message ?? ""));
      });
    }

    await withCap("c", async () => {
      const id = await order({ transfer: null });
      const deps = inflated(585);
      const { over } = await overChoice(id, deps);
      check("c", "legacy quote keeps extra at 0", over.extraPence === 0);
      const res = await buyLabelsForOrder({
        supabase: seller, orderId: id, lang: "en",
        rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
        confirmExtraPence: 150,
        deps,
      });
      check("c", "legacy over-allowance still rejected", !res.ok && res.message === labelCopy("en").choiceOverAllowance, String(res.message));
      check("c", "legacy order stays PAID", (await readOrder(id, columnsReady)).status === "PAID" && (await shipmentCount(id)) === 0);
    });

    if (columnsReady) {
      await withCap("d", async () => {
        const paymentIntentId = await paidTransfer(1200);
        const id = await order({ transfer: 1200, paymentIntentId });
        const deps = { ...inflated(585), ...sentryStub().deps };
        const { over, extra } = await overChoice(id, deps);
        const first = await buyLabelsForOrder({
          supabase: seller, orderId: id, lang: "en",
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
          confirmExtraPence: extra,
          deps,
        });
        const row = await readOrder(id, true);
        const reversals = await reversalsOf(paymentIntentId);
        check("d", "purchase succeeds with confirmation", first.ok && row.status === "DISPATCHED", String(first.message ?? ""));
        check("d", "reversal created once", reversals.length === 1 && reversals[0]!.amount === extra, `count=${reversals.length}`);
        check("d", "columns recorded", row.seller_extra_label_cost_pence === extra && row.seller_extra_recovered_pence === extra && row.seller_extra_recovery_error == null, JSON.stringify(row));
        const again = await buyOrderLabels({ supabase: seller, orderId: id, absorbPlannedOverspend: true, deps });
        await recoverSellerExtraLabelCost({ orderId: id, extraPence: extra, deps });
        const transferId = await findPaymentIntentTransferId(stripe, paymentIntentId);
        const { data: refRow } = await admin.from("orders").select("order_ref").eq("id", id).single();
        const replay = await stripe.transfers.createReversal(
          transferId!,
          {
            amount: extra,
            metadata: {
              order_id: id,
              order_ref: String(refRow?.order_ref ?? ""),
              purpose: "seller_label_extra",
            },
          },
          { idempotencyKey: `label-extra:${id}` },
        );
        check(
          "d",
          "retry creates no second reversal",
          again.ok && replay.amount === extra && (await reversalsOf(paymentIntentId)).length === 1,
        );
      });

      await withCap("e", async () => {
        const paymentIntentId = await paidTransfer(40);
        const id = await order({ transfer: 40, paymentIntentId });
        const watch = sentryStub();
        const deps = { ...inflated(585), ...watch.deps };
        const { over, extra } = await overChoice(id, deps);
        const bought = await buyLabelsForOrder({
          supabase: seller, orderId: id, lang: "en",
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
          confirmExtraPence: extra,
          deps,
        });
        const row = await readOrder(id, true);
        check("e", "partial recovery recorded", bought.ok && row.seller_extra_label_cost_pence === extra && row.seller_extra_recovered_pence === 40 && row.seller_extra_recovered_pence < extra, JSON.stringify(row));
        check("e", "error text set", typeof row.seller_extra_recovery_error === "string" && row.seller_extra_recovery_error.length > 0);
        check("e", "labels and dispatch stay", row.status === "DISPATCHED" && (await shipmentCount(id)) === 1);
        check("e", "Sentry called for partial recovery", watch.sentry.length === 1);
        check("e", "partial reversal is on the transfer", (await reversalsOf(paymentIntentId)).some((row) => row.amount === 40));
      });

      await withCap("f", async () => {
        const paymentIntentId = await paidTransfer(1200);
        const id = await order({ transfer: 1200, paymentIntentId });
        const watch = sentryStub();
        const deps = {
          ...inflated(585),
          ...watch.deps,
          createReversal: async () => {
            throw new Error("stub reversal failed");
          },
        };
        const { over, extra } = await overChoice(id, deps);
        const bought = await buyLabelsForOrder({
          supabase: seller, orderId: id, lang: "en",
          rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
          confirmExtraPence: extra,
          deps,
        });
        const row = await readOrder(id, true);
        check("f", "labels and dispatch stay after reversal failure", bought.ok && row.status === "DISPATCHED" && (await shipmentCount(id)) === 1, String(bought.message ?? ""));
        check("f", "recovered stays 0 and error set", row.seller_extra_label_cost_pence === extra && row.seller_extra_recovered_pence === 0 && Boolean(row.seller_extra_recovery_error));
        check("f", "Sentry called", watch.sentry.length === 1);
        check("f", "failed reversal left the transfer untouched", (await reversalsOf(paymentIntentId)).length === 0);
      });
    }

    await withCap("g", async () => {
      const transfer = 1000;
      const recovered = 250;
      const full = refundSellerReversalPence({
        refundAmountPence: 1500,
        goodsTotalPence: 1500,
        sellerTransferPence: transfer,
        sellerExtraRecoveredPence: recovered,
      });
      check("g", "full refund reversal uses transfer minus recovered", full === 750, String(full));
      check("g", "reversals together never exceed the transfer", full + recovered <= transfer);
      const none = refundSellerReversalPence({
        refundAmountPence: 1500,
        goodsTotalPence: 1500,
        sellerTransferPence: 100,
        sellerExtraRecoveredPence: 250,
      });
      check("g", "base never negative", none === 0, String(none));
      const unchanged = refundSellerReversalPence({
        refundAmountPence: 1500,
        goodsTotalPence: 1500,
        sellerTransferPence: transfer,
      });
      check("g", "no extra recovery keeps today's reversal", unchanged === transfer);
    });

    await withCap("h", async () => {
      if (columnsReady) {
        skip("h", "columns are present");
        return;
      }
      const id = await order({ transfer: 1200 });
      const deps = inflated(585);
      const { over } = await overChoice(id, deps);
      check("h", "missing columns keep extra at 0", over.extraPence === 0 && !over.withinAllowance);
      const res = await buyLabelsForOrder({
        supabase: seller, orderId: id, lang: "en",
        rateChoices: [{ parcelIndex: 0, rateObjectId: over.objectId }],
        confirmExtraPence: 150,
        deps,
      });
      check("h", "missing columns reject over-allowance as today", !res.ok && res.message === labelCopy("en").choiceOverAllowance, String(res.message));
      check("h", "order stays PAID", (await readOrder(id, false)).status === "PAID");
    });

    await withCap("i", async () => {
      const id = await order({ transfer: 1200, packed: [planned] });
      const deps = inflated(585);
      const q = (await quoteParcelRates(seller, id, { createShipment: deps.createShipment })).parcels[0]!;
      const pick = q.rates.find((r) => r.autoPick);
      check("i", "as-planned over-allowance pick has no seller extra", pick?.pricePence === 585 && pick.extraPence === 0 && pick.withinAllowance, JSON.stringify(pick));
      const bought = await buyLabelsForOrder({
        supabase: seller, orderId: id, lang: "en",
        rateChoices: [{ parcelIndex: 0, rateObjectId: pick!.objectId }],
        deps,
      });
      const row = await readOrder(id, columnsReady);
      check("i", "as-planned purchase still succeeds", bought.ok && row.status === "DISPATCHED", String(bought.message ?? ""));
      if (columnsReady) {
        check("i", "as-planned records no extra", row.seller_extra_label_cost_pence === 0 && row.seller_extra_recovered_pence === 0);
      }
      const cron = readFileSync(resolve(root, "src/lib/cron/auto-labels.ts"), "utf8");
      const bulk = readFileSync(resolve(root, "src/lib/orders/buy-labels.ts"), "utf8");
      const buyAll = bulk.slice(bulk.indexOf("export async function buyAllOrderLabels"));
      check("i", "auto-label and buy-all send no rateChoices", !cron.includes("rateChoices") && !buyAll.includes("rateChoices") && !buyAll.includes("confirmExtraPence"));
    });
  } catch (err) {
    check("setup", "crashed", false, (err as Error)?.message ?? String(err));
  } finally {
    server.kill();
    if (accountId) {
      await stripe.accounts.del(accountId).catch((err) => console.error(`cleanup account: ${(err as Error).message}`));
    }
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
    for (const caseId of [...new Set([...results.map((r) => r.caseId), ...skipped])]) {
      const rows = results.filter((r) => r.caseId === caseId);
      const passed = rows.filter((r) => r.ok).length;
      console.log(`CASE ${caseId}: passed=${passed} failed=${rows.length - passed} skipped=${skipped.filter((s) => s === caseId).length}`);
    }
    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`);
    process.exit(failed ? 1 : 0);
  }
}

await main();
