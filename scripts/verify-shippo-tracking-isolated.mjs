/**
 * Step 28b — Isolated Shippo test-mode dispatch + track_updated webhook.
 * Throwaway ZZ-TEST-SHIPPO-* shops only. Never touches herbal-tisane-shop.
 *
 *   node scripts/verify-shippo-tracking-isolated.mjs
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import {
  assertNotPilotBusiness,
  createAdmin,
  deleteTestBusiness,
  loadVerifyEnv,
  newRunId,
  PILOT_SLUG,
  PILOT_NAME,
} from "./lib/verify-harness.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

const BAKER_ST = {
  line1: "221B Baker Street",
  line2: "Flat 2",
  city: "London",
  postcode: "NW1 6XE",
  country: "GB",
};

function loadEnvFile() {
  const envPath = resolve(root, ".env.local");
  if (!existsSync(envPath)) return {};
  const env = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    env[t.slice(0, eq)] = t.slice(eq + 1).replace(/^["']|["']$/g, "");
  }
  return env;
}

const fileEnv = loadEnvFile();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
loadVerifyEnv();
process.env.TWILIO_DRY_RUN = "true";

const shippoKey = (process.env.SHIPPO_API_KEY ?? "").trim();
if (!shippoKey.startsWith("shippo_test_")) {
  console.error(
    "ABORT — SHIPPO_API_KEY must start with shippo_test_ (no live Shippo spend).",
  );
  process.exit(2);
}

const webhookSecret = (process.env.SHIPPO_WEBHOOK_SECRET ?? "").trim();
if (
  !webhookSecret ||
  webhookSecret.startsWith("test-") ||
  webhookSecret.startsWith("your-")
) {
  console.error(
    "ABORT — SHIPPO_WEBHOOK_SECRET missing or placeholder in .env.local",
  );
  process.exit(2);
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const admin = createAdmin();
const runId = newRunId("shiptrk");
const tag = runId.replace(/^shiptrk-/, "").slice(0, 10);
const results = [];
const shopsToClean = [];

function record(name, passed, detail) {
  results.push({ name, passed, detail: detail ?? "" });
  console.log(`${passed ? "PASS" : "FAIL"} — ${name}`);
  if (detail) console.log(`       ${detail}`);
}

function must(data, error, label) {
  if (error) throw new Error(`${label}: ${error.message}`);
  if (!data) throw new Error(`${label}: no data`);
  return data;
}

async function timed(label, fn, capMs = 120_000) {
  const t0 = Date.now();
  const out = await fn();
  const ms = Date.now() - t0;
  if (ms > capMs) {
    throw new Error(`Step "${label}" exceeded ${capMs}ms (took ${ms}ms)`);
  }
  if (ms > 5 * 60_000) {
    throw new Error(`Step "${label}" exceeded 5 minutes`);
  }
  return { out, ms };
}

async function signIn(email, password) {
  const client = createClient(url, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (error) throw error;
  return data.session.access_token;
}

async function apiPost(token, path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

function trackPayload({ trackingNumber, carrier, status, eventId }) {
  return {
    event: "track_updated",
    event_id: eventId,
    data: {
      tracking_number: trackingNumber,
      carrier,
      tracking_status: {
        status,
        status_date: new Date().toISOString(),
      },
    },
  };
}

async function postShippoWebhook(payload, token) {
  const qs = token === null ? "" : `?token=${encodeURIComponent(token)}`;
  const body = JSON.stringify(payload);
  const response = await fetch(`${BASE}/api/webhooks/shippo${qs}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(payload.event_id
        ? { "Idempotency-Key": String(payload.event_id) }
        : {}),
    },
    body,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

function uniqueZzTracking(slot) {
  return `ZZ${tag}${slot}${randomBytes(3).toString("hex")}`.toUpperCase();
}

async function createThrowawayShop(suffix) {
  const email = `zz-shippo-${tag}${suffix}@example.com`;
  const password = `ZzShip-${tag}!aA1`;
  const slug = `zz-test-shippo-${tag}${suffix}`.slice(0, 48);
  const name = `ZZ-TEST-SHIPPO-${tag}-${suffix}`;
  if (
    slug === PILOT_SLUG ||
    name === PILOT_NAME ||
    slug.startsWith("ek-pousser") ||
    slug.includes("herbal-tisane")
  ) {
    throw new Error("refusing pilot");
  }

  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;

  const sellerPhone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const waPhone = `+4477009${String(
    (Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) + 41) %
      100000,
  ).padStart(5, "0")}`;

  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: true,
      stripe_transfers_capability_active: true,
      stripe_connected_account_id: `acct_zzship_${tag}${suffix}`,
      whatsapp_phone_e164: waPhone,
      seller_whatsapp_phone_e164: sellerPhone,
      dispatch_address_line1: "10 Downing Street",
      dispatch_city: "London",
      dispatch_postcode: "SW1A 2AA",
    })
    .select("id, slug, name")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  await assertNotPilotBusiness(admin, business.id, "createThrowawayShop");
  const shop = { userId, email, password, business, sellerPhone };
  shopsToClean.push(shop);
  return shop;
}

async function createPaidOrder(shop, { suffix }) {
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({
      business_id: shop.business.id,
      phone_e164: `+4477009${String(
        Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) %
          100000,
      ).padStart(5, "0")}`,
      name: `Shippo Buyer ${suffix}`,
      preferred_language: "en",
    })
    .select("id, phone_e164")
    .single();
  must(customer, cErr, "customer");

  const { data: product, error: pErr } = await admin
    .from("products")
    .insert({
      business_id: shop.business.id,
      name: `Shippo Mug ${suffix}`,
      price_pence: 1200,
      active: true,
    })
    .select("id")
    .single();
  must(product, pErr, "product");

  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      business_id: shop.business.id,
      label: "Standard",
      stock_quantity: 20,
      reserved_quantity: 0,
      track_inventory: true,
      weight_grams: 350,
    })
    .select("id")
    .single();
  must(variant, vErr, "variant");

  const orderRef = `TF-ZZS${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const paidAt = new Date().toISOString();
  const { data: order, error: oErr } = await admin
    .from("orders")
    .insert({
      business_id: shop.business.id,
      customer_id: customer.id,
      order_ref: orderRef,
      status: "PAID",
      total_pence: 1200,
      refunded_amount_pence: 0,
      channel: "storefront",
      shipping_address: BAKER_ST,
      created_at: paidAt,
    })
    .select("id, order_ref, status, customer_id")
    .single();
  must(order, oErr, "order");

  const { error: iErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: shop.business.id,
    product_variant_id: variant.id,
    quantity: 1,
    unit_price_pence: 1200,
  });
  if (iErr) throw iErr;

  await admin.from("order_status_history").insert({
    order_id: order.id,
    business_id: shop.business.id,
    from_status: "AWAITING_PAYMENT",
    to_status: "PAID",
    changed_at: paidAt,
  });

  return { order, customer };
}

async function loadOrder(orderId) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, order_ref, status, tracking_status, tracking_updated_at, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, shippo_shipment_id, shippo_transaction_id, customer_id, business_id",
    )
    .eq("id", orderId)
    .single();
  must(data, error, "loadOrder");
  return data;
}

/** After real Shippo dispatch, stamp a unique ZZ tracking number for webhook tests. */
async function stampUniqueTracking(orderId, slot) {
  const trackingNumber = uniqueZzTracking(slot);
  const carrier = "ZZ Test Carrier";
  const { error } = await admin
    .from("orders")
    .update({
      dispatch_tracking_number: trackingNumber,
      dispatch_carrier: carrier,
    })
    .eq("id", orderId);
  if (error) throw error;
  return { trackingNumber, carrier };
}

async function countBuyerOutbound(customerId, sinceIso) {
  const { data, error } = await admin
    .from("messages")
    .select("id, normalised_text, created_at, raw_payload")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

async function countSellerDeliveryIssue(businessId, orderRef, sinceIso) {
  const { data, error } = await admin
    .from("messages")
    .select("id, normalised_text, created_at, raw_payload")
    .eq("business_id", businessId)
    .eq("direction", "outbound")
    .gte("created_at", sinceIso)
    .ilike("normalised_text", `%${orderRef}%`)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []).filter((m) =>
    /delivery problem|problème de livraison|carrier reports|transporteur/i.test(
      m.normalised_text ?? "",
    ),
  );
}

async function fetchTrackingPage(orderRef) {
  const response = await fetch(`${BASE}/t/${encodeURIComponent(orderRef)}`, {
    redirect: "manual",
  });
  const html = (await response.text()).replace(/<!--[\s\S]*?-->/g, "");
  return { status: response.status, html };
}

/** Current-status line is "Dispatched · placed …" — not progress milestone labels. */
function pageShowsCurrentStatus(html, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}\\s*·\\s*placed`, "i").test(html);
}

async function ratesAndDispatch(token, orderId) {
  const quoted = await apiPost(
    token,
    `/api/orders/${orderId}/shipping-rates`,
    {},
  );
  const rates = Array.isArray(quoted.json.rates) ? quoted.json.rates : [];
  const first = rates[0];
  if (quoted.status !== 200 || !first?.objectId) {
    return { quoted, purchased: null, rates, first: null };
  }
  const purchased = await apiPost(token, `/api/orders/${orderId}/dispatch`, {
    rateObjectId: first.objectId,
    shipmentId: quoted.json.shipmentId,
    carrier: first.carrier,
  });
  await new Promise((r) => setTimeout(r, 800));
  return { quoted, purchased, rates, first };
}

async function main() {
  const globalStart = Date.now();
  let pilotSnapshot = null;

  try {
    const { data: pilot } = await admin
      .from("businesses")
      .select("id, slug, name, updated_at")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    pilotSnapshot = pilot;

    const { out: shopMain } = await timed("create main shop", () =>
      createThrowawayShop("m"),
    );
    console.log(`Main shop: ${shopMain.business.name}`);
    console.log(`BASE=${BASE} TWILIO_DRY_RUN=${process.env.TWILIO_DRY_RUN}`);

    const { out: orderA } = await timed("seed order A", () =>
      createPaidOrder(shopMain, { suffix: "A" }),
    );
    const { out: orderFail } = await timed("seed FAILURE order", () =>
      createPaidOrder(shopMain, { suffix: "F" }),
    );

    const tokenMain = await signIn(shopMain.email, shopMain.password);

    // ----- a. Rates -----
    const { out: ratesStep, ms: ratesMs } = await timed("shipping-rates A", () =>
      apiPost(tokenMain, `/api/orders/${orderA.order.id}/shipping-rates`, {}),
    );
    const rates = Array.isArray(ratesStep.json.rates) ? ratesStep.json.rates : [];
    const firstRate = rates[0];
    const ratesOk =
      ratesStep.status === 200 &&
      typeof ratesStep.json.shipmentId === "string" &&
      ratesStep.json.shipmentId.length > 8 &&
      rates.length >= 1 &&
      Boolean(firstRate?.objectId) &&
      Boolean(firstRate?.carrier) &&
      Boolean(firstRate?.amount);
    record(
      "a. Real Shippo test-mode rates returned",
      ratesOk,
      `http=${ratesStep.status} ms=${ratesMs} rates=${rates.length} err=${ratesStep.json.error ?? ""}`,
    );
    if (!ratesOk) throw new Error("Cannot continue without rates");

    // ----- b. Dispatch -----
    const { out: purchased, ms: dispatchMs } = await timed("dispatch A", () =>
      apiPost(tokenMain, `/api/orders/${orderA.order.id}/dispatch`, {
        rateObjectId: firstRate.objectId,
        shipmentId: ratesStep.json.shipmentId,
        carrier: firstRate.carrier,
      }),
    );
    await new Promise((r) => setTimeout(r, 800));
    let dispatchedA = await loadOrder(orderA.order.id);
    const dispatchOk =
      purchased.status === 200 &&
      purchased.json.action === "dispatched" &&
      dispatchedA.status === "DISPATCHED" &&
      Boolean(dispatchedA.dispatch_tracking_number) &&
      Boolean(dispatchedA.dispatch_carrier) &&
      Boolean(dispatchedA.dispatch_label_url);
    record(
      "b. Dispatch stores tracking + carrier + label; status DISPATCHED",
      dispatchOk,
      `http=${purchased.status} action=${purchased.json.action} orderStatus=${dispatchedA.status} ms=${dispatchMs}`,
    );
    if (!dispatchOk) throw new Error("Cannot continue without dispatch");

    const trackA = await stampUniqueTracking(orderA.order.id, "A");
    dispatchedA = await loadOrder(orderA.order.id);

    const trackPage1 = await fetchTrackingPage(dispatchedA.order_ref);
    record(
      "f1. /t current-status line shows Dispatched after dispatch",
      trackPage1.status === 200 &&
        pageShowsCurrentStatus(trackPage1.html, "Dispatched"),
      `http=${trackPage1.status}`,
    );

    // ----- c1. TRANSIT -----
    const transitId = `evt_transit_${randomBytes(8).toString("hex")}`;
    const { out: transitRes, ms: transitMs } = await timed(
      "webhook TRANSIT",
      () =>
        postShippoWebhook(
          trackPayload({ ...trackA, status: "TRANSIT", eventId: transitId }),
          webhookSecret,
        ),
    );
    const afterTransit = await loadOrder(orderA.order.id);
    record(
      "c1. TRANSIT → stays DISPATCHED, tracking_status=TRANSIT",
      transitRes.status === 200 &&
        transitRes.json.ok === true &&
        transitRes.json.action === "tracking_stored" &&
        afterTransit.status === "DISPATCHED" &&
        afterTransit.tracking_status === "TRANSIT",
      `http=${transitRes.status} action=${transitRes.json.action} orderStatus=${afterTransit.status} tracking_status=${afterTransit.tracking_status} ms=${transitMs}`,
    );

    const trackPage2 = await fetchTrackingPage(dispatchedA.order_ref);
    record(
      "f2. /t current-status still Dispatched after TRANSIT",
      trackPage2.status === 200 &&
        pageShowsCurrentStatus(trackPage2.html, "Dispatched"),
      `http=${trackPage2.status}`,
    );

    // ----- c2. DELIVERED -----
    const deliverSince = new Date().toISOString();
    const deliveredId = `evt_delivered_${randomBytes(8).toString("hex")}`;
    const deliveredPayload = trackPayload({
      ...trackA,
      status: "DELIVERED",
      eventId: deliveredId,
    });
    const { out: deliverRes, ms: deliverMs } = await timed(
      "webhook DELIVERED",
      () => postShippoWebhook(deliveredPayload, webhookSecret),
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterDeliver = await loadOrder(orderA.order.id);
    const afterDeliverMsgs = await countBuyerOutbound(
      orderA.order.customer_id,
      deliverSince,
    );
    const deliveryMsgs = afterDeliverMsgs.filter((m) =>
      /delivered|livré|order_delivered/i.test(
        `${m.normalised_text ?? ""} ${JSON.stringify(m.raw_payload ?? {})}`,
      ),
    );
    record(
      "c2. DELIVERED → order DELIVERED + buyer message queued (dry-run)",
      deliverRes.status === 200 &&
        deliverRes.json.ok === true &&
        afterDeliver.status === "DELIVERED" &&
        deliveryMsgs.length >= 1,
      `http=${deliverRes.status} action=${deliverRes.json.action} orderStatus=${afterDeliver.status} deliveryMsgs=${deliveryMsgs.length} ms=${deliverMs}`,
    );

    const trackPage3 = await fetchTrackingPage(dispatchedA.order_ref);
    record(
      "f3. /t current-status shows Delivered after DELIVERED webhook",
      trackPage3.status === 200 &&
        pageShowsCurrentStatus(trackPage3.html, "Delivered"),
      `http=${trackPage3.status}`,
    );

    // ----- e. Idempotency -----
    const msgsBeforeIdem = await countBuyerOutbound(
      orderA.order.customer_id,
      deliverSince,
    );
    const { out: idemRes, ms: idemMs } = await timed(
      "webhook DELIVERED repeat",
      () => postShippoWebhook(deliveredPayload, webhookSecret),
    );
    await new Promise((r) => setTimeout(r, 400));
    const afterIdem = await loadOrder(orderA.order.id);
    const msgsAfterIdem = await countBuyerOutbound(
      orderA.order.customer_id,
      deliverSince,
    );
    record(
      "e. Idempotent DELIVERED repeat → 200, no duplicate buyer msg",
      idemRes.status === 200 &&
        afterIdem.status === "DELIVERED" &&
        msgsAfterIdem.length === msgsBeforeIdem.length &&
        (idemRes.json.duplicate === true ||
          idemRes.json.action === "already_delivered"),
      `http=${idemRes.status} duplicate=${idemRes.json.duplicate} action=${idemRes.json.action} msgs=${msgsBeforeIdem.length}->${msgsAfterIdem.length} ms=${idemMs}`,
    );

    // ----- d. Security -----
    const statusBeforeSec = afterIdem.status;
    const trackingBeforeSec = afterIdem.tracking_status;
    const { out: noTok } = await timed("webhook no token", () =>
      postShippoWebhook(
        trackPayload({
          ...trackA,
          status: "TRANSIT",
          eventId: `evt_notok_${randomBytes(6).toString("hex")}`,
        }),
        null,
      ),
    );
    const { out: badTok } = await timed("webhook bad token", () =>
      postShippoWebhook(
        trackPayload({
          ...trackA,
          status: "TRANSIT",
          eventId: `evt_badtok_${randomBytes(6).toString("hex")}`,
        }),
        "definitely-wrong-token-value",
      ),
    );
    const afterSec = await loadOrder(orderA.order.id);
    record(
      "d. Missing/wrong token → 401, order unchanged",
      noTok.status === 401 &&
        badTok.status === 401 &&
        afterSec.status === statusBeforeSec &&
        afterSec.tracking_status === trackingBeforeSec,
      `noTokenHttp=${noTok.status} badTokenHttp=${badTok.status} orderStatus=${afterSec.status}`,
    );

    // ----- c3. FAILURE on separate order -----
    const { out: fDispatch, ms: fDispatchMs } = await timed(
      "rates+dispatch FAILURE order",
      () => ratesAndDispatch(tokenMain, orderFail.order.id),
    );
    let dispatchedFail = await loadOrder(orderFail.order.id);
    const fOk =
      fDispatch.quoted.status === 200 &&
      fDispatch.purchased?.status === 200 &&
      dispatchedFail.status === "DISPATCHED";
    record(
      "c3prep. FAILURE-path order dispatched",
      fOk,
      `quoteHttp=${fDispatch.quoted.status} dispatchHttp=${fDispatch.purchased?.status} orderStatus=${dispatchedFail.status} ms=${fDispatchMs}`,
    );
    if (!fOk) throw new Error("FAILURE order dispatch failed");

    const trackFail = await stampUniqueTracking(orderFail.order.id, "F");
    dispatchedFail = await loadOrder(orderFail.order.id);

    const failSince = new Date().toISOString();
    const failId = `evt_fail_${randomBytes(8).toString("hex")}`;
    const { out: failRes, ms: failMs } = await timed("webhook FAILURE", () =>
      postShippoWebhook(
        trackPayload({
          ...trackFail,
          status: "FAILURE",
          eventId: failId,
        }),
        webhookSecret,
      ),
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterFail = await loadOrder(orderFail.order.id);
    const sellerAlerts = await countSellerDeliveryIssue(
      shopMain.business.id,
      dispatchedFail.order_ref,
      failSince,
    );
    record(
      "c3. FAILURE → seller notified, order stays DISPATCHED (not DELIVERED)",
      failRes.status === 200 &&
        failRes.json.action === "delivery_issue" &&
        afterFail.status === "DISPATCHED" &&
        afterFail.tracking_status === "FAILURE" &&
        sellerAlerts.length >= 1,
      `http=${failRes.status} action=${failRes.json.action} orderStatus=${afterFail.status} tracking_status=${afterFail.tracking_status} sellerAlerts=${sellerAlerts.length} ms=${failMs}`,
    );

    const trackPageFail = await fetchTrackingPage(dispatchedFail.order_ref);
    record(
      "f4. /t FAILURE order current-status is Dispatched (not Delivered)",
      trackPageFail.status === 200 &&
        pageShowsCurrentStatus(trackPageFail.html, "Dispatched") &&
        !pageShowsCurrentStatus(trackPageFail.html, "Delivered"),
      `http=${trackPageFail.status}`,
    );

    // ----- Collision: shop A DELIVERED + shop B DISPATCHED, same tracking -----
    const { out: shopCollA } = await timed("create collision shop A", () =>
      createThrowawayShop("ca"),
    );
    const { out: shopCollB } = await timed("create collision shop B", () =>
      createThrowawayShop("cb"),
    );
    const { out: collOrderA } = await timed("seed collision A", () =>
      createPaidOrder(shopCollA, { suffix: "CA" }),
    );
    const { out: collOrderB } = await timed("seed collision B", () =>
      createPaidOrder(shopCollB, { suffix: "CB" }),
    );
    const { out: collOrderBFail } = await timed("seed collision B fail", () =>
      createPaidOrder(shopCollB, { suffix: "CBF" }),
    );

    const tokenA = await signIn(shopCollA.email, shopCollA.password);
    const tokenB = await signIn(shopCollB.email, shopCollB.password);

    const sharedTracking = uniqueZzTracking("X");
    const sharedCarrier = "ZZ Collision Carrier";

    // Dispatch both via Shippo, then stamp THE SAME ZZ tracking on both rows.
    const dispA = await ratesAndDispatch(tokenA, collOrderA.order.id);
    const dispB = await ratesAndDispatch(tokenB, collOrderB.order.id);
    const dispBFail = await ratesAndDispatch(tokenB, collOrderBFail.order.id);
    if (
      dispA.purchased?.status !== 200 ||
      dispB.purchased?.status !== 200 ||
      dispBFail.purchased?.status !== 200
    ) {
      throw new Error("collision dispatch failed");
    }

    // Mark A as old DELIVERED with prior tracking_status DELIVERED
    await admin
      .from("orders")
      .update({
        status: "DELIVERED",
        dispatch_tracking_number: sharedTracking,
        dispatch_carrier: sharedCarrier,
        tracking_status: "DELIVERED",
        tracking_updated_at: new Date(Date.now() - 86_400_000).toISOString(),
        delivered_at: new Date(Date.now() - 86_400_000).toISOString(),
      })
      .eq("id", collOrderA.order.id);
    await admin.from("order_status_history").insert({
      order_id: collOrderA.order.id,
      business_id: shopCollA.business.id,
      from_status: "DISPATCHED",
      to_status: "DELIVERED",
      changed_at: new Date(Date.now() - 86_400_000).toISOString(),
    });

    // B stays DISPATCHED with same tracking; ensure newer dispatch history
    await admin
      .from("orders")
      .update({
        dispatch_tracking_number: sharedTracking,
        dispatch_carrier: sharedCarrier,
        tracking_status: null,
        tracking_updated_at: null,
      })
      .eq("id", collOrderB.order.id);
    await admin.from("order_status_history").insert({
      order_id: collOrderB.order.id,
      business_id: shopCollB.business.id,
      from_status: "PAID",
      to_status: "DISPATCHED",
      changed_at: new Date().toISOString(),
    });

    const beforeA = await loadOrder(collOrderA.order.id);
    const collisionTrack = {
      trackingNumber: sharedTracking,
      carrier: sharedCarrier,
    };

    const { out: colTransit } = await timed("collision TRANSIT", () =>
      postShippoWebhook(
        trackPayload({
          ...collisionTrack,
          status: "TRANSIT",
          eventId: `evt_col_tr_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    const afterColTransitA = await loadOrder(collOrderA.order.id);
    const afterColTransitB = await loadOrder(collOrderB.order.id);
    record(
      "collision TRANSIT: only shop B DISPATCHED updates; shop A unchanged",
      colTransit.status === 200 &&
        colTransit.json.action === "tracking_stored" &&
        afterColTransitB.status === "DISPATCHED" &&
        afterColTransitB.tracking_status === "TRANSIT" &&
        afterColTransitA.status === "DELIVERED" &&
        afterColTransitA.tracking_status === beforeA.tracking_status,
      `http=${colTransit.status} A.status=${afterColTransitA.status} A.tracking=${afterColTransitA.tracking_status} B.status=${afterColTransitB.status} B.tracking=${afterColTransitB.tracking_status}`,
    );

    const colDeliverSince = new Date().toISOString();
    const { out: colDeliver } = await timed("collision DELIVERED", () =>
      postShippoWebhook(
        trackPayload({
          ...collisionTrack,
          status: "DELIVERED",
          eventId: `evt_col_del_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterColDelA = await loadOrder(collOrderA.order.id);
    const afterColDelB = await loadOrder(collOrderB.order.id);
    const colBuyerMsgs = (
      await countBuyerOutbound(collOrderB.order.customer_id, colDeliverSince)
    ).filter((m) =>
      /delivered|livré|order_delivered/i.test(
        `${m.normalised_text ?? ""} ${JSON.stringify(m.raw_payload ?? {})}`,
      ),
    );
    record(
      "collision DELIVERED: only shop B becomes DELIVERED + buyer msg; A frozen",
      colDeliver.status === 200 &&
        afterColDelB.status === "DELIVERED" &&
        colBuyerMsgs.length >= 1 &&
        afterColDelA.status === "DELIVERED" &&
        afterColDelA.tracking_status === beforeA.tracking_status,
      `http=${colDeliver.status} action=${colDeliver.json.action} A.tracking=${afterColDelA.tracking_status} B.status=${afterColDelB.status} buyerMsgs=${colBuyerMsgs.length}`,
    );

    // FAILURE on a separate DISPATCHED order on shop B (unique tracking)
    const failTrackB = await stampUniqueTracking(collOrderBFail.order.id, "Y");
    const colFailSince = new Date().toISOString();
    const { out: colFail } = await timed("collision FAILURE (shop B other order)", () =>
      postShippoWebhook(
        trackPayload({
          ...failTrackB,
          status: "FAILURE",
          eventId: `evt_col_fail_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterColFailOrd = await loadOrder(collOrderBFail.order.id);
    const afterColFailA = await loadOrder(collOrderA.order.id);
    const colSellerAlerts = await countSellerDeliveryIssue(
      shopCollB.business.id,
      afterColFailOrd.order_ref,
      colFailSince,
    );
    record(
      "collision FAILURE: shop B seller alert on separate order; shop A untouched",
      colFail.status === 200 &&
        colFail.json.action === "delivery_issue" &&
        afterColFailOrd.status === "DISPATCHED" &&
        afterColFailOrd.tracking_status === "FAILURE" &&
        colSellerAlerts.length >= 1 &&
        afterColFailA.status === "DELIVERED" &&
        afterColFailA.tracking_status === beforeA.tracking_status,
      `http=${colFail.status} Bfail.status=${afterColFailOrd.status} sellerAlerts=${colSellerAlerts.length} A.tracking=${afterColFailA.tracking_status}`,
    );

    // ----- 25 old DELIVERED + 1 new DISPATCHED sharing one tracking number -----
    const { out: shopFlood } = await timed("create flood shop", () =>
      createThrowawayShop("fl"),
    );
    const floodTracking = uniqueZzTracking("Z");
    const floodCarrier = "ZZ Flood Carrier";
    const oldFloodIds = [];
    const floodBase = Date.now() - 7 * 86_400_000;

    const { ms: floodSeedMs } = await timed("seed 25 old DELIVERED flood orders", async () => {
      for (let i = 0; i < 25; i++) {
        const seeded = await createPaidOrder(shopFlood, { suffix: `FL${i}` });
        const deliveredAt = new Date(floodBase + i * 60_000).toISOString();
        const { error: upErr } = await admin
          .from("orders")
          .update({
            status: "DELIVERED",
            dispatch_tracking_number: floodTracking,
            dispatch_carrier: floodCarrier,
            tracking_status: "DELIVERED",
            tracking_updated_at: deliveredAt,
            delivered_at: deliveredAt,
          })
          .eq("id", seeded.order.id);
        if (upErr) throw upErr;
        await admin.from("order_status_history").insert({
          order_id: seeded.order.id,
          business_id: shopFlood.business.id,
          from_status: "DISPATCHED",
          to_status: "DELIVERED",
          changed_at: deliveredAt,
        });
        oldFloodIds.push(seeded.order.id);
      }
    });
    console.log(`       seeded 25 old orders in ${floodSeedMs}ms`);

    const { out: floodOpenSeed } = await timed("seed flood open", () =>
      createPaidOrder(shopFlood, { suffix: "FLOPEN" }),
    );
    const tokenFlood = await signIn(shopFlood.email, shopFlood.password);
    const floodDisp = await ratesAndDispatch(tokenFlood, floodOpenSeed.order.id);
    if (floodDisp.purchased?.status !== 200) {
      throw new Error("flood open dispatch failed");
    }
    await admin
      .from("orders")
      .update({
        dispatch_tracking_number: floodTracking,
        dispatch_carrier: floodCarrier,
        tracking_status: null,
        tracking_updated_at: null,
      })
      .eq("id", floodOpenSeed.order.id);
    await admin.from("order_status_history").insert({
      order_id: floodOpenSeed.order.id,
      business_id: shopFlood.business.id,
      from_status: "PAID",
      to_status: "DISPATCHED",
      changed_at: new Date().toISOString(),
    });

    const beforeOld = [];
    for (const id of oldFloodIds) {
      const row = await loadOrder(id);
      beforeOld.push({
        id,
        status: row.status,
        tracking_status: row.tracking_status,
      });
    }

    const floodTrack = {
      trackingNumber: floodTracking,
      carrier: floodCarrier,
    };
    const { out: floodTransit } = await timed("flood TRANSIT", () =>
      postShippoWebhook(
        trackPayload({
          ...floodTrack,
          status: "TRANSIT",
          eventId: `evt_flood_tr_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    const afterFloodTransitOpen = await loadOrder(floodOpenSeed.order.id);
    let oldTransitOk = true;
    for (const snap of beforeOld) {
      const row = await loadOrder(snap.id);
      if (
        row.status !== snap.status ||
        row.tracking_status !== snap.tracking_status
      ) {
        oldTransitOk = false;
        break;
      }
    }
    record(
      "flood TRANSIT: only newest DISPATCHED updates among 25+1 shared tracking",
      floodTransit.status === 200 &&
        floodTransit.json.action === "tracking_stored" &&
        floodTransit.json.orderId === floodOpenSeed.order.id &&
        afterFloodTransitOpen.status === "DISPATCHED" &&
        afterFloodTransitOpen.tracking_status === "TRANSIT" &&
        oldTransitOk,
      `http=${floodTransit.status} openId=${floodOpenSeed.order.id} actionOrderId=${floodTransit.json.orderId} open.tracking=${afterFloodTransitOpen.tracking_status} oldFrozen=${oldTransitOk}`,
    );

    const floodDeliverSince = new Date().toISOString();
    const { out: floodDeliver } = await timed("flood DELIVERED", () =>
      postShippoWebhook(
        trackPayload({
          ...floodTrack,
          status: "DELIVERED",
          eventId: `evt_flood_del_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterFloodDelOpen = await loadOrder(floodOpenSeed.order.id);
    let oldDeliverOk = true;
    for (const snap of beforeOld) {
      const row = await loadOrder(snap.id);
      if (
        row.status !== snap.status ||
        row.tracking_status !== snap.tracking_status
      ) {
        oldDeliverOk = false;
        break;
      }
    }
    const floodBuyerMsgs = (
      await countBuyerOutbound(
        floodOpenSeed.order.customer_id,
        floodDeliverSince,
      )
    ).filter((m) =>
      /delivered|livré|order_delivered/i.test(
        `${m.normalised_text ?? ""} ${JSON.stringify(m.raw_payload ?? {})}`,
      ),
    );
    record(
      "flood DELIVERED: only newest open order becomes DELIVERED; 25 old frozen",
      floodDeliver.status === 200 &&
        afterFloodDelOpen.status === "DELIVERED" &&
        floodBuyerMsgs.length >= 1 &&
        oldDeliverOk,
      `http=${floodDeliver.status} open.status=${afterFloodDelOpen.status} buyerMsgs=${floodBuyerMsgs.length} oldFrozen=${oldDeliverOk}`,
    );

    // ----- 25 no-history DISPATCHED (bumped updated_at) + 1 with real history -----
    const { out: shopRank } = await timed("create rank shop", () =>
      createThrowawayShop("rk"),
    );
    const rankTracking = uniqueZzTracking("R");
    const rankCarrier = "ZZ Rank Carrier";
    const staleIds = [];
    const { ms: rankSeedMs } = await timed(
      "seed 25 no-history DISPATCHED with bumped updated_at",
      async () => {
        for (let i = 0; i < 25; i++) {
          const seeded = await createPaidOrder(shopRank, { suffix: `RK${i}` });
          // DISPATCHED with shared tracking, but NO DISPATCHED history row.
          const { error: upErr } = await admin
            .from("orders")
            .update({
              status: "DISPATCHED",
              dispatch_tracking_number: rankTracking,
              dispatch_carrier: rankCarrier,
              tracking_status: null,
              tracking_updated_at: null,
            })
            .eq("id", seeded.order.id);
          if (upErr) throw upErr;
          // Bump updated_at via a tracking write (the bug class under test).
          const { error: bumpErr } = await admin
            .from("orders")
            .update({
              tracking_status: "UNKNOWN",
              tracking_updated_at: new Date().toISOString(),
            })
            .eq("id", seeded.order.id);
          if (bumpErr) throw bumpErr;
          staleIds.push(seeded.order.id);
        }
      },
    );
    console.log(`       seeded 25 no-history orders in ${rankSeedMs}ms`);

    const { out: rankOpenSeed } = await timed("seed rank open with history", () =>
      createPaidOrder(shopRank, { suffix: "RKOPEN" }),
    );
    const tokenRank = await signIn(shopRank.email, shopRank.password);
    const rankDisp = await ratesAndDispatch(tokenRank, rankOpenSeed.order.id);
    if (rankDisp.purchased?.status !== 200) {
      throw new Error("rank open dispatch failed");
    }
    await admin
      .from("orders")
      .update({
        dispatch_tracking_number: rankTracking,
        dispatch_carrier: rankCarrier,
        tracking_status: null,
        tracking_updated_at: null,
      })
      .eq("id", rankOpenSeed.order.id);
    // Real DISPATCHED history — must outrank no-history peers.
    await admin.from("order_status_history").insert({
      order_id: rankOpenSeed.order.id,
      business_id: shopRank.business.id,
      from_status: "PAID",
      to_status: "DISPATCHED",
      changed_at: new Date().toISOString(),
    });

    const beforeStale = [];
    for (const id of staleIds) {
      const row = await loadOrder(id);
      beforeStale.push({
        id,
        status: row.status,
        tracking_status: row.tracking_status,
      });
    }

    const rankTrack = {
      trackingNumber: rankTracking,
      carrier: rankCarrier,
    };
    const { out: rankTransit } = await timed("rank TRANSIT", () =>
      postShippoWebhook(
        trackPayload({
          ...rankTrack,
          status: "TRANSIT",
          eventId: `evt_rank_tr_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    const afterRankTransitOpen = await loadOrder(rankOpenSeed.order.id);
    let staleTransitOk = true;
    for (const snap of beforeStale) {
      const row = await loadOrder(snap.id);
      if (
        row.status !== snap.status ||
        row.tracking_status !== snap.tracking_status
      ) {
        staleTransitOk = false;
        break;
      }
    }
    record(
      "rank TRANSIT: history-backed order wins over 25 no-history bumped peers",
      rankTransit.status === 200 &&
        rankTransit.json.action === "tracking_stored" &&
        rankTransit.json.orderId === rankOpenSeed.order.id &&
        afterRankTransitOpen.status === "DISPATCHED" &&
        afterRankTransitOpen.tracking_status === "TRANSIT" &&
        staleTransitOk,
      `http=${rankTransit.status} openId=${rankOpenSeed.order.id} actionOrderId=${rankTransit.json.orderId} open.tracking=${afterRankTransitOpen.tracking_status} staleFrozen=${staleTransitOk}`,
    );

    const rankDeliverSince = new Date().toISOString();
    const { out: rankDeliver } = await timed("rank DELIVERED", () =>
      postShippoWebhook(
        trackPayload({
          ...rankTrack,
          status: "DELIVERED",
          eventId: `evt_rank_del_${randomBytes(6).toString("hex")}`,
        }),
        webhookSecret,
      ),
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterRankDelOpen = await loadOrder(rankOpenSeed.order.id);
    let staleDeliverOk = true;
    for (const snap of beforeStale) {
      const row = await loadOrder(snap.id);
      if (
        row.status !== snap.status ||
        row.tracking_status !== snap.tracking_status
      ) {
        staleDeliverOk = false;
        break;
      }
    }
    const rankBuyerMsgs = (
      await countBuyerOutbound(
        rankOpenSeed.order.customer_id,
        rankDeliverSince,
      )
    ).filter((m) =>
      /delivered|livré|order_delivered/i.test(
        `${m.normalised_text ?? ""} ${JSON.stringify(m.raw_payload ?? {})}`,
      ),
    );
    record(
      "rank DELIVERED: only history-backed order becomes DELIVERED; 25 stale frozen",
      rankDeliver.status === 200 &&
        afterRankDelOpen.status === "DELIVERED" &&
        rankBuyerMsgs.length >= 1 &&
        staleDeliverOk,
      `http=${rankDeliver.status} open.status=${afterRankDelOpen.status} buyerMsgs=${rankBuyerMsgs.length} staleFrozen=${staleDeliverOk}`,
    );

    // Pilot untouched
    const { data: pilotAfter } = await admin
      .from("businesses")
      .select("id, slug, name, updated_at")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    record(
      "pilot shop untouched",
      Boolean(pilotSnapshot) &&
        Boolean(pilotAfter) &&
        pilotAfter.id === pilotSnapshot.id &&
        pilotAfter.updated_at === pilotSnapshot.updated_at,
      `pilotSlug=${PILOT_SLUG}`,
    );
  } finally {
    for (const shop of shopsToClean) {
      try {
        await deleteTestBusiness(admin, shop.business.id, {
          ownerUserId: shop.userId,
        });
        console.log(`cleaned up ${shop.business.slug}`);
      } catch (err) {
        console.error(
          `cleanup failed for ${shop.business?.slug}:`,
          err?.message ?? err,
        );
      }
    }
  }

  const failed = results.filter((r) => !r.passed);
  console.log("\n======== assertion table ========");
  for (const r of results) {
    console.log(`${r.passed ? "PASS" : "FAIL"} | ${r.name} | ${r.detail}`);
  }
  console.log(
    `\n${results.length - failed.length}/${results.length} passed in ${Date.now() - globalStart}ms`,
  );
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error("FAILED:", err.message ?? err);
  process.exit(1);
});
