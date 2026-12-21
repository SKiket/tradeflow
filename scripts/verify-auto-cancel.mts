/**
 * Step 34b-3c-2 — automatic cancel of unpacked paid delivery orders.
 * Throwaway ZZ-TEST-AUTOCAN-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Pure checks always; DB checks skip
 * until 20261220280000_auto_cancel.sql is applied.
 *
 *   npx --yes tsx scripts/verify-auto-cancel.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";

import { runPackReminders } from "../src/lib/cron/pack-reminders.ts";
import {
  AUTO_CANCEL_ENABLED,
  autoCancelBuyerText,
  autoCancelSellerText,
  autoCancelWarnDateYmd,
  autoCancelWarningText,
  isAutoCancelCandidate,
  isAutoCancelWarnDue,
  runAutoCancel,
} from "../src/lib/orders/auto-cancel.ts";
import {
  addCalendarDays,
  addLondonWorkingDays,
  formatDispatchByDate,
  londonClock,
} from "../src/lib/orders/delivery-estimate.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split(
    "\n",
  )) {
    const tline = line.trim();
    if (!tline || tline.startsWith("#")) continue;
    const eq = tline.indexOf("=");
    if (eq === -1) continue;
    let v = tline.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[tline.slice(0, eq)] = v;
  }
  return env;
}

const fileEnv = loadEnv();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const stripe = new Stripe(stripeKey, { apiVersion: "2026-06-24.dahlia" });
const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-AUTOCAN-${tag}`;
const started = Date.now();

type Shop = {
  userId: string;
  businessId: string;
  sellerPhone: string;
  name: string;
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];
const skipped: string[] = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}
function skip(name: string) {
  skipped.push(name);
  console.log(`SKIP  ${name}`);
}

function fakePhone(): string {
  return `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
}

type HeartbeatRow = Record<string, unknown>;

async function snapshotHeartbeats(): Promise<HeartbeatRow[]> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .order("job_name");
  if (error) throw error;
  return (data ?? []) as HeartbeatRow[];
}

async function restoreHeartbeats(rows: HeartbeatRow[]) {
  const { data: current, error: readError } = await admin
    .from("cron_heartbeats")
    .select("job_name");
  if (readError) throw readError;
  const keep = new Set(rows.map((row) => String(row.job_name)));
  for (const row of current ?? []) {
    const job = String(row.job_name);
    if (!keep.has(job)) {
      await admin.from("cron_heartbeats").delete().eq("job_name", job);
    }
  }
  for (const row of rows) {
    const { error } = await admin.from("cron_heartbeats").upsert(row, {
      onConflict: "job_name",
    });
    if (error) throw error;
  }
}

function heartbeatsMatch(before: HeartbeatRow[], after: HeartbeatRow[]): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-autocan-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-autocan-${tag}-${suffix}@example.com`;
  const password = `ZzAutoCan-${tag}!aA1`;
  const sellerPhone = fakePhone();
  const name = `${NAME}-${suffix}`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
      dispatch_address_line1: "27 Old Gloucester Street",
      dispatch_city: "London",
      dispatch_postcode: "WC1N 3AX",
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    businessId: business.id as string,
    sellerPhone,
    name,
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_refunds").delete().in("order_id", orderIds);
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("order_shipments").delete().in("order_id", orderIds);
    await admin.from("disputes").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  await admin
    .from("inventory_movements")
    .delete()
    .eq("business_id", shop.businessId);
  const { data: products } = await admin
    .from("products")
    .select("id")
    .eq("business_id", shop.businessId);
  const productIds = (products ?? []).map((p) => p.id as string);
  if (productIds.length) {
    await admin.from("product_variants").delete().in("product_id", productIds);
    await admin.from("products").delete().in("id", productIds);
  }
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId);
  const customerIds = (customers ?? []).map((c) => c.id as string);
  if (customerIds.length) {
    await admin.from("messages").delete().in("customer_id", customerIds);
    await admin.from("customers").delete().in("id", customerIds);
  }
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("auto_cancel_warned_at, auto_cancelled_at, cancelled_late_at")
    .limit(1);
  if (error) {
    console.warn("DB auto-cancel columns missing.", error.message);
    return false;
  }
  return true;
}

async function createCustomer(businessId: string, lang: "en" | "fr" = "en") {
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: `ZZ-TEST-AUTOCAN ${tag}`,
      preferred_language: lang,
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return { id: data.id as string, phone: data.phone_e164 as string };
}

async function openSellerWindow(shop: Shop, lang: "en" | "fr" = "en") {
  const { error } = await admin.from("customers").insert({
    business_id: shop.businessId,
    phone_e164: shop.sellerPhone,
    name: `ZZ-TEST-AUTOCAN seller ${tag}`,
    preferred_language: lang,
    last_customer_message_at: new Date().toISOString(),
  });
  if (error) throw error;
}

async function createCatalog(businessId: string, stock: number) {
  const { data: product, error: pErr } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: `ZZ AutoCancel Tea ${tag}`,
      price_pence: 1500,
      active: true,
      size_class: "small",
    })
    .select("id")
    .single();
  if (pErr) throw pErr;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      business_id: businessId,
      label: "default",
      track_inventory: true,
      stock_quantity: stock,
      reserved_quantity: 0,
      weight_grams: 500,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return { variantId: variant.id as string };
}

async function paidIntent(amount: number, orderRef: string): Promise<string> {
  const pi = await stripe.paymentIntents.create({
    amount,
    currency: "gbp",
    payment_method_types: ["card"],
    payment_method: "pm_card_visa",
    confirm: true,
    metadata: { order_ref: orderRef, zz_test: tag },
  });
  if (pi.status !== "succeeded") throw new Error(`PI status ${pi.status}`);
  return pi.id;
}

async function createOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  opts: {
    status?: string;
    delivery?: "delivery" | "collect";
    dispatchBy: string | null;
    packed?: boolean;
    withPayment?: boolean;
  },
) {
  const qty = 2;
  const goods = 3000;
  const delivery = opts.delivery === "collect" ? 0 : 449;
  const orderRef = `TF-AC${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const pi =
    opts.withPayment === false
      ? null
      : await paidIntent(goods + delivery, orderRef);
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: orderRef,
      status: opts.status ?? "PAID",
      total_pence: goods,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.delivery ?? "delivery",
      delivery_service: "standard",
      delivery_fee_pence: delivery,
      delivery_courier_cost_pence: delivery ? 285 : 0,
      seller_transfer_pence: 0,
      stripe_payment_intent_id: pi,
      dispatch_by: opts.dispatchBy,
      packed_at: opts.packed ? new Date().toISOString() : null,
      thread_id: randomUUID(),
      shipping_address: {
        line1: "10 Downing Street",
        city: "London",
        postcode: "SW1A 2AA",
        country: "GB",
      },
    })
    .select("id, order_ref, status, total_pence, delivery_fee_pence")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: businessId,
    product_variant_id: variantId,
    quantity: qty,
    unit_price_pence: 1500,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, order_ref, status, packed_at, auto_cancel_warned_at, auto_cancelled_at, cancelled_late_at, restocked_at, labels_claimed_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readStock(variantId: string): Promise<number> {
  const { data, error } = await admin
    .from("product_variants")
    .select("stock_quantity")
    .eq("id", variantId)
    .single();
  if (error) throw error;
  return Number(data.stock_quantity) || 0;
}

async function refundCount(orderId: string): Promise<number> {
  const { data, error } = await admin
    .from("order_refunds")
    .select("id")
    .eq("order_id", orderId);
  if (error) throw error;
  return (data ?? []).length;
}

async function refundAmount(orderId: string): Promise<number> {
  const { data } = await admin
    .from("order_refunds")
    .select("amount_pence")
    .eq("order_id", orderId)
    .maybeSingle();
  return Number(data?.amount_pence) || 0;
}

async function buyerTexts(customerId: string): Promise<string[]> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

async function sellerTexts(shop: Shop): Promise<string[]> {
  const { data: customer } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (!customer) return [];
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customer.id)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

function dispatchByForWarnDate(warnYmd: string): string {
  let cursor = warnYmd;
  for (let i = 0; i < 21; i += 1) {
    cursor = addCalendarDays(cursor, -1);
    if (autoCancelWarnDateYmd(cursor) === warnYmd) return cursor;
  }
  throw new Error(`no dispatch_by for warn date ${warnYmd}`);
}

const ENABLED_CHECKS = [
  "enabled warning sent once",
  "second warning run sends nothing",
  "order not warned yet is not cancelled",
  "warned order past the date is cancelled with full refund, restock once, buyer once, seller once",
  "second cancel run does nothing",
  "busy claim → no change, failure reported",
  "busy claim retried next run",
  "refund failure → not restocked, claim released, failure reported",
  "FR buyer and seller auto-cancel messages",
];

async function main() {
  let exitCode = 0;
  const shops: Shop[] = [];
  let heartbeatsBefore: HeartbeatRow[] = [];
  let heartbeatCaptured = false;

  try {
    heartbeatsBefore = await snapshotHeartbeats();
    heartbeatCaptured = true;

    check("AUTO_CANCEL_ENABLED is false", AUTO_CANCEL_ENABLED === false);

    const friday = "2026-07-17";
    check(
      "Friday + 2 working days skips the weekend",
      addLondonWorkingDays(friday, 2) === "2026-07-21",
      addLondonWorkingDays(friday, 2),
    );
    check(
      "bank holiday is skipped in the working-day count",
      addLondonWorkingDays("2026-12-23", 2) === "2026-12-29",
      addLondonWorkingDays("2026-12-23", 2),
    );

    const justPast = {
      status: "PAID",
      delivery_method: "delivery",
      deleted_at: null,
      packed_at: null,
      dispatch_by: "2026-07-20",
    };
    check(
      "unpacked paid order just past dispatch_by is not eligible",
      !isAutoCancelCandidate(justPast, "2026-07-21"),
    );
    check(
      "past dispatch_by + 2 working days is eligible",
      isAutoCancelCandidate(
        { ...justPast, dispatch_by: "2026-07-17" },
        "2026-07-22",
      ),
    );
    check(
      "packed order is not eligible",
      !isAutoCancelCandidate(
        {
          ...justPast,
          dispatch_by: "2026-07-17",
          packed_at: "2026-07-18T10:00:00Z",
        },
        "2026-07-22",
      ),
    );
    check(
      "dispatched order is not eligible",
      !isAutoCancelCandidate(
        { ...justPast, dispatch_by: "2026-07-17", status: "DISPATCHED" },
        "2026-07-22",
      ),
    );
    check(
      "collect order is not eligible",
      !isAutoCancelCandidate(
        {
          ...justPast,
          dispatch_by: "2026-07-17",
          delivery_method: "collect",
        },
        "2026-07-22",
      ),
    );
    check(
      "disputed order is not eligible",
      !isAutoCancelCandidate(
        { ...justPast, dispatch_by: "2026-07-17", hasOpenDispute: true },
        "2026-07-22",
      ),
    );
    check(
      "order with no dispatch_by is not eligible",
      !isAutoCancelCandidate({ ...justPast, dispatch_by: null }, "2026-07-22"),
    );
    check(
      "warning is due on the cutoff day",
      isAutoCancelWarnDue(
        { ...justPast, dispatch_by: "2026-07-17" },
        "2026-07-21",
      ),
    );

    const warnEn = autoCancelWarningText({
      lang: "en",
      orderRef: "TF-ABC123",
      packByDate: "Tue 21 Jul",
    });
    const frWarnDate = formatDispatchByDate("2026-07-21", "fr");
    const warnFr = autoCancelWarningText({
      lang: "fr",
      orderRef: "TF-ABC123",
      packByDate: frWarnDate,
    });
    const buyerEn = autoCancelBuyerText({
      lang: "en",
      orderRef: "TF-ABC123",
      amountLabel: "£34.49",
    });
    const buyerFr = autoCancelBuyerText({
      lang: "fr",
      orderRef: "TF-ABC123",
      amountLabel: "£34.49",
    });
    const sellerEn = autoCancelSellerText({ lang: "en", orderRef: "TF-ABC123" });
    const sellerFr = autoCancelSellerText({ lang: "fr", orderRef: "TF-ABC123" });
    check(
      "EN seller warning copy",
      warnEn ===
        "Order TF-ABC123 has not been packed. If it is not packed by Tue 21 Jul it will be cancelled and refunded in full.",
      warnEn,
    );
    check(
      "FR seller warning copy has no double stop after juil.",
      warnFr ===
        `La commande TF-ABC123 n'a pas été emballée. Si elle n'est pas emballée d'ici ${frWarnDate} elle sera annulée et remboursée intégralement.` &&
        frWarnDate.includes("juil.") &&
        !warnFr.includes("juil..") &&
        !warnFr.includes(".."),
      warnFr,
    );
    check(
      "EN buyer auto-cancel copy",
      buyerEn ===
        "Sorry, order TF-ABC123 was not sent by the seller in time, so we have cancelled it. Your full refund of £34.49 is on its way and can take 5 to 10 working days.",
      buyerEn,
    );
    check(
      "FR buyer auto-cancel copy",
      buyerFr ===
        "Désolé, la commande TF-ABC123 n'a pas été envoyée à temps par le vendeur, nous l'avons donc annulée. Votre remboursement intégral de £34.49 est en route et peut prendre 5 à 10 jours ouvrés.",
      buyerFr,
    );
    check(
      "EN seller auto-cancel copy",
      sellerEn ===
        "Order TF-ABC123 was cancelled automatically because it was not packed in time. It has been refunded in full and the stock returned.",
      sellerEn,
    );
    check(
      "FR seller auto-cancel copy",
      sellerFr ===
        "La commande TF-ABC123 a été annulée automatiquement parce qu'elle n'a pas été emballée à temps. Elle a été remboursée intégralement et le stock a été remis en vente.",
      sellerFr,
    );

    const midday = new Date("2026-07-22T11:00:00.000Z"); // 12:00 London
    const warnDay = new Date("2026-07-21T11:00:00.000Z");
    const warnToday = londonClock(warnDay).ymd;

    const darkShop = await createShop("dark");
    shops.push(darkShop);
    await openSellerWindow(darkShop);
    const darkBuyer = await createCustomer(darkShop.businessId, "en");
    const darkCatalog = await createCatalog(darkShop.businessId, 8);
    const darkOrder = await createOrder(
      darkShop.businessId,
      darkBuyer.id,
      darkCatalog.variantId,
      { dispatchBy: "2026-07-17", withPayment: false },
    );
    const darkRun = await runAutoCancel(admin, {
      now: midday,
      businessIds: [darkShop.businessId],
    });
    const darkAfter = await admin
      .from("orders")
      .select("status, packed_at")
      .eq("id", darkOrder.id)
      .maybeSingle();
    check(
      "dark mode writes nothing, refunds nothing, logs counts",
      AUTO_CANCEL_ENABLED === false &&
        darkRun.warned === 0 &&
        darkRun.cancelled === 0 &&
        darkRun.runSummary === "would warn 1, would cancel 0" &&
        darkAfter.data?.status === "PAID" &&
        (await refundCount(darkOrder.id as string)) === 0 &&
        (await buyerTexts(darkBuyer.id)).length === 0 &&
        (await sellerTexts(darkShop)).length === 0,
      JSON.stringify({ darkRun, darkAfter: darkAfter.data }),
    );

    if (!(await columnsReady())) {
      for (const name of ENABLED_CHECKS) skip(name);
    } else {
      const warnShop = await createShop("warn");
      shops.push(warnShop);
      await openSellerWindow(warnShop, "en");
      const warnCatalog = await createCatalog(warnShop.businessId, 8);
      const warnBuyer = await createCustomer(warnShop.businessId, "en");
      const warnDispatch = dispatchByForWarnDate(warnToday);
      const warnOrder = await createOrder(
        warnShop.businessId,
        warnBuyer.id,
        warnCatalog.variantId,
        { dispatchBy: warnDispatch, withPayment: false },
      );
      const warn1 = await runAutoCancel(admin, {
        now: warnDay,
        businessIds: [warnShop.businessId],
        enabled: true,
      });
      const warnAfter = await readOrder(warnOrder.id as string);
      const sellerWarn = await sellerTexts(warnShop);
      check(
        "enabled warning sent once",
        warn1.warned === 1 &&
          Boolean(warnAfter?.auto_cancel_warned_at) &&
          sellerWarn.length === 1 &&
          sellerWarn[0] ===
            autoCancelWarningText({
              lang: "en",
              orderRef: String(warnOrder.order_ref),
              packByDate: formatDispatchByDate(warnToday, "en"),
            }),
        JSON.stringify({ warn1, sellerWarn, warnAfter }),
      );
      const warn2 = await runAutoCancel(admin, {
        now: warnDay,
        businessIds: [warnShop.businessId],
        enabled: true,
      });
      check(
        "second warning run sends nothing",
        warn2.warned === 0 && (await sellerTexts(warnShop)).length === 1,
        JSON.stringify(warn2),
      );

      const unwarnedShop = await createShop("unwarned");
      shops.push(unwarnedShop);
      await openSellerWindow(unwarnedShop, "en");
      const unwarnedCatalog = await createCatalog(unwarnedShop.businessId, 8);
      const unwarnedBuyer = await createCustomer(unwarnedShop.businessId, "en");
      const unwarned = await createOrder(
        unwarnedShop.businessId,
        unwarnedBuyer.id,
        unwarnedCatalog.variantId,
        { dispatchBy: "2026-07-17", withPayment: false },
      );
      const unwarnedRun = await runAutoCancel(admin, {
        now: midday,
        businessIds: [unwarnedShop.businessId],
        enabled: true,
      });
      const unwarnedAfter = await readOrder(unwarned.id as string);
      check(
        "order not warned yet is not cancelled",
        unwarnedAfter?.status === "PAID" &&
          unwarnedAfter?.auto_cancelled_at == null &&
          Boolean(unwarnedAfter?.auto_cancel_warned_at) &&
          (await refundCount(unwarned.id as string)) === 0 &&
          unwarnedRun.cancelled === 0 &&
          unwarnedRun.warned === 1,
        JSON.stringify({ unwarnedRun, unwarnedAfter }),
      );

      const cancelShop = await createShop("cancel");
      shops.push(cancelShop);
      await openSellerWindow(cancelShop, "en");
      const cancelCatalog = await createCatalog(cancelShop.businessId, 8);
      const cancelBuyer = await createCustomer(cancelShop.businessId, "en");
      const cancelOrder = await createOrder(
        cancelShop.businessId,
        cancelBuyer.id,
        cancelCatalog.variantId,
        { dispatchBy: "2026-07-17" },
      );
      await admin
        .from("orders")
        .update({ auto_cancel_warned_at: "2026-07-21T11:00:00.000Z" })
        .eq("id", cancelOrder.id);
      const stockBefore = await readStock(cancelCatalog.variantId);
      const cancelRun = await runPackReminders(admin, {
        now: midday,
        businessIds: [cancelShop.businessId],
        autoCancelEnabled: true,
      });
      const cancelAfter = await readOrder(cancelOrder.id as string);
      const stockAfter = await readStock(cancelCatalog.variantId);
      const buyerTold = await buyerTexts(cancelBuyer.id);
      const sellerTold = await sellerTexts(cancelShop);
      check(
        "warned order past the date is cancelled with full refund, restock once, buyer once, seller once",
        cancelRun.runSummary?.includes("cancelled 1") === true &&
          (await refundCount(cancelOrder.id as string)) === 1 &&
          (await refundAmount(cancelOrder.id as string)) === 3449 &&
          stockAfter === stockBefore + 2 &&
          Boolean(cancelAfter?.auto_cancelled_at) &&
          Boolean(cancelAfter?.restocked_at) &&
          cancelAfter?.status === "REFUND_PENDING" &&
          buyerTold.filter((t) =>
            t.includes("was not sent by the seller in time"),
          ).length === 1 &&
          sellerTold.filter((t) =>
            t.includes("cancelled automatically because it was not packed"),
          ).length === 1,
        JSON.stringify({
          cancelRun,
          cancelAfter,
          stockBefore,
          stockAfter,
          buyerTold,
          sellerTold,
        }),
      );

      const second = await runAutoCancel(admin, {
        now: midday,
        businessIds: [cancelShop.businessId],
        enabled: true,
      });
      check(
        "second cancel run does nothing",
        second.cancelled === 0 &&
          (await refundCount(cancelOrder.id as string)) === 1 &&
          (await readStock(cancelCatalog.variantId)) === stockAfter &&
          (await buyerTexts(cancelBuyer.id)).filter((t) =>
            t.includes("was not sent by the seller in time"),
          ).length === 1,
        JSON.stringify(second),
      );

      const busyShop = await createShop("busy");
      shops.push(busyShop);
      await openSellerWindow(busyShop, "en");
      const busyCatalog = await createCatalog(busyShop.businessId, 8);
      const busyBuyer = await createCustomer(busyShop.businessId, "en");
      const busyOrder = await createOrder(
        busyShop.businessId,
        busyBuyer.id,
        busyCatalog.variantId,
        { dispatchBy: "2026-07-17" },
      );
      await admin
        .from("orders")
        .update({
          auto_cancel_warned_at: "2026-07-21T11:00:00.000Z",
          labels_claimed_at: new Date().toISOString(),
        })
        .eq("id", busyOrder.id);
      const stockBusy = await readStock(busyCatalog.variantId);
      const busyRun = await runAutoCancel(admin, {
        now: midday,
        businessIds: [busyShop.businessId],
        enabled: true,
      });
      const busyAfter = await readOrder(busyOrder.id as string);
      check(
        "busy claim → no change, failure reported",
        busyRun.cancelled === 0 &&
          busyRun.failures >= 1 &&
          busyAfter?.status === "PAID" &&
          busyAfter?.auto_cancelled_at == null &&
          (await refundCount(busyOrder.id as string)) === 0 &&
          (await readStock(busyCatalog.variantId)) === stockBusy,
        JSON.stringify({ busyRun, busyAfter }),
      );
      await admin
        .from("orders")
        .update({ labels_claimed_at: null })
        .eq("id", busyOrder.id);
      const retry = await runAutoCancel(admin, {
        now: midday,
        businessIds: [busyShop.businessId],
        enabled: true,
      });
      const retryAfter = await readOrder(busyOrder.id as string);
      const { data: retryRefunds, error: retryRefundErr } = await admin
        .from("order_refunds")
        .select("id, status")
        .eq("order_id", busyOrder.id);
      if (retryRefundErr) throw retryRefundErr;
      check(
        "busy claim retried next run",
        retry.cancelled >= 1 &&
          (retryAfter?.status === "REFUND_PENDING" ||
            retryAfter?.status === "REFUNDED") &&
          (retryRefunds ?? []).length === 1 &&
          Boolean(retryAfter?.auto_cancelled_at) &&
          Boolean(retryAfter?.restocked_at) &&
          retryAfter?.labels_claimed_at == null,
        JSON.stringify({
          retry,
          status: retryAfter?.status ?? null,
          auto_cancelled_at: retryAfter?.auto_cancelled_at ?? null,
          cancelled_late_at: retryAfter?.cancelled_late_at ?? null,
          restocked_at: retryAfter?.restocked_at ?? null,
          labels_claimed_at: retryAfter?.labels_claimed_at ?? null,
          refundCount: (retryRefunds ?? []).length,
          refunds: (retryRefunds ?? []).map((row) => ({
            id: row.id,
            status: row.status,
          })),
        }),
      );

      const failShop = await createShop("fail");
      shops.push(failShop);
      await openSellerWindow(failShop, "en");
      const failCatalog = await createCatalog(failShop.businessId, 8);
      const failBuyer = await createCustomer(failShop.businessId, "en");
      const failOrder = await createOrder(
        failShop.businessId,
        failBuyer.id,
        failCatalog.variantId,
        { dispatchBy: "2026-07-17" },
      );
      await admin
        .from("orders")
        .update({ auto_cancel_warned_at: "2026-07-21T11:00:00.000Z" })
        .eq("id", failOrder.id);
      const stockFail = await readStock(failCatalog.variantId);
      const failRun = await runAutoCancel(admin, {
        now: midday,
        businessIds: [failShop.businessId],
        enabled: true,
        cancelDeps: {
          initiateRefund: async () => {
            throw new Error("injected_refund_failure");
          },
        },
      });
      const failAfter = await readOrder(failOrder.id as string);
      check(
        "refund failure → not restocked, claim released, failure reported",
        failRun.cancelled === 0 &&
          failRun.failures >= 1 &&
          failAfter?.status === "PAID" &&
          failAfter?.restocked_at == null &&
          failAfter?.labels_claimed_at == null &&
          failAfter?.auto_cancelled_at == null &&
          (await readStock(failCatalog.variantId)) === stockFail &&
          (await refundCount(failOrder.id as string)) === 0,
        JSON.stringify({ failRun, failAfter }),
      );

      const frShop = await createShop("fr");
      shops.push(frShop);
      await openSellerWindow(frShop, "fr");
      const frCatalog = await createCatalog(frShop.businessId, 8);
      const frBuyer = await createCustomer(frShop.businessId, "fr");
      const frOrder = await createOrder(
        frShop.businessId,
        frBuyer.id,
        frCatalog.variantId,
        { dispatchBy: "2026-07-17" },
      );
      await admin
        .from("orders")
        .update({ auto_cancel_warned_at: "2026-07-21T11:00:00.000Z" })
        .eq("id", frOrder.id);
      await runAutoCancel(admin, {
        now: midday,
        businessIds: [frShop.businessId],
        enabled: true,
      });
      const frBuyerTold = await buyerTexts(frBuyer.id);
      const frSellerTold = await sellerTexts(frShop);
      check(
        "FR buyer and seller auto-cancel messages",
        (frBuyerTold.at(-1) ?? "").includes("n'a pas été envoyée à temps") &&
          (frSellerTold.at(-1) ?? "").includes("annulée automatiquement") &&
          !(frBuyerTold.at(-1) ?? "").includes("..") &&
          !(frSellerTold.at(-1) ?? "").includes(".."),
        JSON.stringify({ frBuyerTold, frSellerTold }),
      );
    }
  } catch (err) {
    console.error("verify-auto-cancel crashed:", err);
    exitCode = 1;
  } finally {
    if (heartbeatCaptured) {
      try {
        await restoreHeartbeats(heartbeatsBefore);
      } catch (e) {
        console.error(
          "heartbeat restore failed",
          e instanceof Error ? e.message : e,
        );
      }
    }
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  if (heartbeatCaptured) {
    try {
      const heartbeatsAfter = await snapshotHeartbeats();
      check(
        "cron_heartbeats rows left unchanged",
        heartbeatsMatch(heartbeatsBefore, heartbeatsAfter),
        JSON.stringify({ before: heartbeatsBefore, after: heartbeatsAfter }),
      );
    } catch (e) {
      fail(
        "cron_heartbeats rows left unchanged",
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed, ${skipped.length} skipped (${results.length} total)`,
  );
  if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed > 0) exitCode = 1;
  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
