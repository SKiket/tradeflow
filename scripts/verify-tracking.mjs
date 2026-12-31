/**
 * Verifies the public /t/[orderRef] tracking page:
 *   1. Unauthenticated page for a real order — status, items, history; no PII
 *   2. Dispatched order with Shippo tracking shows a real carrier link
 *   3. Unknown order_ref is a clean not-found
 *   4. Another business's order_ref only exposes that order's own safe fields
 *   5. Tracking URL is in fulfil/dispatch WhatsApp copy and dashboard detail
 *
 * Run:
 *   node scripts/verify-tracking.mjs
 *   BASE_URL=https://jelillow.com node scripts/verify-tracking.mjs
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createBrowserClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import {
  createAdmin,
  createMappedThrowawayShop,
  deleteTestBusiness,
  ensureSeedCatalog,
  hashTag,
  liveVariants,
  loadVerifyEnv,
  newRunId,
  phoneFromRunId,
  trackingPath,
} from "./lib/verify-harness.mjs";


const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const runId = newRunId("track");
const tag = runId.replace(/^track-/, "").slice(0, 16);
const APP_ORIGIN = "https://jelillow.com";

const SENSITIVE_FIELD_NAMES = [
  "stripe_payment_intent_id",
  "stripe_checkout_session_id",
  "stripe_connected_account_id",
  "phone_e164",
  "shipping_address",
  "dispatch_label_url",
  "shippo_shipment_id",
  "shippo_transaction_id",
  "customer_id",
  "business_id",
  "owner_user_id",
  "whatsapp_phone_e164",
  "dispatch_address_line1",
];

function loadEnv() {
  const env = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    let v = t.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[t.slice(0, eq)] = v;
  }
  return env;
}

const env = loadVerifyEnv();
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const admin = createAdmin();
const anonClient = createClient(url, anon, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const results = [];
function record(name, passed, detail) {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"} — ${name}`);
  if (detail) console.log(`       ${detail}`);
}

function leakedSensitive(payload, extraForbidden = []) {
  const haystack = payload.toLowerCase();
  const hits = [];
  for (const field of SENSITIVE_FIELD_NAMES) {
    if (haystack.includes(field.toLowerCase())) hits.push(field);
  }
  for (const value of extraForbidden) {
    if (value && payload.includes(value)) hits.push(value);
  }
  return hits;
}

async function fetchPublic(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { Accept: "text/html,application/xhtml+xml" },
    redirect: "manual",
    cache: "no-store",
  });
  const body = await response.text();
  return { status: response.status, body };
}

async function mintSellerCookies(email) {
  const cookies = [];
  const supabase = createBrowserClient(url, anon, {
    cookies: {
      getAll() {
        return cookies.map((c) => ({ name: c.name, value: c.value }));
      },
      setAll(toSet) {
        for (const c of toSet) {
          const i = cookies.findIndex((x) => x.name === c.name);
          if (i >= 0) cookies[i] = { name: c.name, value: c.value };
          else cookies.push({ name: c.name, value: c.value });
        }
      },
    },
  });
  const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkError) throw linkError;
  const { error: otpError } = await supabase.auth.verifyOtp({
    type: "email",
    token_hash: linkData.properties.hashed_token,
  });
  if (otpError) throw otpError;
  return cookies;
}

function sourceContainsTracking() {
  const fulfil = readFileSync(resolve(root, "src/lib/orders/fulfil-order.ts"), "utf8");
  const dispatch = readFileSync(
    resolve(root, "src/lib/orders/dispatch-order.ts"),
    "utf8",
  );
  // Copy moved to i18n keys (fulfil.payment_received / dispatch.track_order); URL builder remains.
  return (
    fulfil.includes("trackingUrl(") &&
    dispatch.includes("trackingUrl(") &&
    fulfil.includes("loadTrackingToken(") &&
    dispatch.includes("loadTrackingToken(") &&
    (dispatch.includes("dispatch.track_order") ||
      dispatch.includes("Track your order:") ||
      dispatch.includes("deliver.track_manage"))
  );
}

async function main() {
  let shop = null;
  let otherShop = null;
  try {
  shop = await createMappedThrowawayShop(admin, {
    prefix: "zz-test-track",
    tag,
    borrowConnect: false,
  });
  otherShop = await createMappedThrowawayShop(admin, {
    prefix: "zz-test-trackb",
    tag,
    borrowConnect: false,
  });
  const products = await ensureSeedCatalog(admin, shop.business.id);
  const mug = products.find((p) => /blue mug/i.test(p.name)) ?? products[0];
  const variant = liveVariants(mug)[0];
  if (!variant) throw new Error("No catalog variant");

  const buyerPhone = phoneFromRunId(runId, 1);
  const { data: customer, error: custErr } = await admin
    .from("customers")
    .insert({
      business_id: shop.business.id,
      phone_e164: buyerPhone,
      name: `Track Verify ${runId}`,
    })
    .select("id, phone_e164, name")
    .single();
  if (custErr || !customer) throw new Error(custErr?.message ?? "customer insert failed");

  const trackingNumber = `TRK${hashTag(runId).toUpperCase()}`;
  const orderRef = `TF-TRK-${hashTag(`${runId}:p`).toUpperCase()}`;
  const { data: dispatched, error: orderErr } = await admin
    .from("orders")
    .insert({
      business_id: shop.business.id,
      customer_id: customer.id,
      channel: "whatsapp",
      status: "DISPATCHED",
      total_pence: mug.price_pence ?? 1200,
      order_ref: orderRef,
      dispatch_tracking_number: trackingNumber,
      dispatch_carrier: "Royal Mail",
    })
    .select(
      "id, order_ref, status, total_pence, refunded_amount_pence, created_at, customer_id, business_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, shippo_transaction_id, stripe_payment_intent_id, shipping_address",
    )
    .single();
  if (orderErr || !dispatched) throw new Error(orderErr?.message ?? "order insert failed");
  await admin.from("order_items").insert({
    order_id: dispatched.id,
    business_id: shop.business.id,
    product_variant_id: variant.id,
    quantity: 1,
    unit_price_pence: mug.price_pence ?? 1200,
  });

  const primary = dispatched;
  const { data: items } = await admin
    .from("order_items")
    .select("quantity, product_variants(label, products(name))")
    .eq("order_id", primary.id);

  const otherBiz = { id: otherShop.business.id, name: otherShop.business.name };
  const otherRef = `TF-ISO-${hashTag(`${runId}:o`).toUpperCase()}`;
  const { data: otherOrder, error: otherErr } = await admin
    .from("orders")
    .insert({
      business_id: otherBiz.id,
      channel: "whatsapp",
      status: "PAID",
      total_pence: 100,
      order_ref: otherRef,
    })
    .select("id, order_ref, status, customer_id, business_id")
    .single();
  if (otherErr || !otherOrder) throw new Error(otherErr?.message ?? "other order insert failed");
  const createdIsolationOrder = false;

  const productNames = (items ?? [])
    .map((row) => {
      const variant = Array.isArray(row.product_variants)
        ? row.product_variants[0]
        : row.product_variants;
      const product = Array.isArray(variant?.products)
        ? variant.products[0]
        : variant?.products;
      return product?.name;
    })
    .filter(Boolean);

  console.log(`BASE ${BASE}`);
  console.log(
    `Primary ${primary.order_ref} status=${primary.status} tracking=${primary.dispatch_tracking_number} carrier=${primary.dispatch_carrier}`,
  );
  if (otherOrder) {
    console.log(`Other ${otherOrder.order_ref} business=${otherBiz.name}`);
  }
  console.log("");

  const { data: anonRow } = await anonClient
    .from("orders")
    .select("id, order_ref, stripe_payment_intent_id")
    .eq("order_ref", primary.order_ref)
    .maybeSingle();
  record(
    "RLS: anon still cannot read orders by order_ref",
    !anonRow,
    `anonRow=${JSON.stringify(anonRow)}`,
  );

  const pathSuffix = await trackingPath(admin, primary.order_ref);
  const page = await fetchPublic(pathSuffix);
  const noToken = await fetchPublic(`/t/${encodeURIComponent(primary.order_ref)}`);
  // business_id appears in public branding asset paths (business-branding/{id}/logo-…)
  // — that is intentional CDN structure, not a sensitive payload leak.
  const brandingSafe = page.body.replace(
    /business-branding\/[0-9a-f-]{36}\//gi,
    "business-branding/<id>/",
  );
  const forbidden = [
    primary.id,
    primary.customer_id,
    customer?.phone_e164,
    primary.stripe_payment_intent_id,
    primary.dispatch_label_url,
    primary.shippo_transaction_id,
    otherOrder?.order_ref,
    otherOrder?.id,
  ].filter(Boolean);
  const leaks = leakedSensitive(brandingSafe, forbidden);
  const itemsVisible = productNames.every((name) => page.body.includes(name));
  const pagePass =
    page.status === 200 &&
    noToken.status === 404 &&
    page.body.includes(primary.order_ref) &&
    itemsVisible &&
    leaks.length === 0;
  record(
    "1. Unauthenticated /t/{order_ref}?k= shows this order only (404 without token), with no sensitive payload",
    pagePass,
    `status=${page.status} noToken=${noToken.status} leaks=${JSON.stringify(leaks)} products=${productNames.join("|")} len=${page.body.length}`,
  );

  const shownTracking = primary.dispatch_tracking_number;
  const carrier = primary.dispatch_carrier ?? "";
  const hasCarrierLink =
    Boolean(shownTracking) &&
    page.body.includes(shownTracking) &&
    (/hermes|evri/i.test(carrier) ? page.body.includes("evri.com") : true) &&
    (/usps/i.test(carrier) ? page.body.includes("tools.usps.com") : true) &&
    page.body.includes("Track with");
  const shippoPass = dispatched
    ? page.status === 200 && Boolean(trackingNumber) && hasCarrierLink
    : false;
  record(
    "2. Dispatched Shippo tracking number is shown with a carrier link",
    shippoPass,
    dispatched
      ? `carrier=${carrier} tracking=${shownTracking} hasLink=${hasCarrierLink}`
      : "No DISPATCHED EK order with a tracking number found",
  );

  const missing = await fetchPublic("/t/TF-DOESNOTEXIST99");
  const missingOk =
    missing.status === 404 &&
    /order not found/i.test(missing.body) &&
    !/internal server error/i.test(missing.body);
  record(
    "3. Unknown order_ref is a clean not-found state",
    missingOk,
    `status=${missing.status} custom=${/order not found/i.test(missing.body)}`,
  );

  if (!otherOrder) {
    record(
      "4. Other-tenant order_ref only exposes that order's own safe fields",
      false,
      "No other-business found to compare",
    );
  } else {
    try {
      const otherPage = await fetchPublic(
        await trackingPath(admin, otherOrder.order_ref),
      );
      let otherPhone = null;
      if (otherOrder.customer_id) {
        const { data: otherCustomer } = await admin
          .from("customers")
          .select("phone_e164")
          .eq("id", otherOrder.customer_id)
          .maybeSingle();
        otherPhone = otherCustomer?.phone_e164 ?? null;
      }
      const otherLeaks = leakedSensitive(otherPage.body, [
        otherOrder.id,
        otherOrder.customer_id,
        otherOrder.business_id,
        otherPhone,
        primary.order_ref,
        primary.id,
        customer?.phone_e164,
      ]);
      const isolated =
        otherPage.status === 200 &&
        otherPage.body.includes(otherOrder.order_ref) &&
        !otherPage.body.includes(primary.order_ref) &&
        otherLeaks.length === 0 &&
        !page.body.includes(otherOrder.order_ref);
      record(
        "4. Other-tenant order_ref only exposes that order's own safe fields",
        isolated,
        `otherStatus=${otherPage.status} otherRef=${otherOrder.order_ref} leaks=${JSON.stringify(otherLeaks)}`,
      );
    } finally {
      if (createdIsolationOrder && otherOrder?.id) {
        const { deleteOrdersByIds } = await import("./lib/verify-harness.mjs");
        await deleteOrdersByIds(admin, [otherOrder.id]);
      }
    }
  }

  const expectedCandidates = [
    `${APP_ORIGIN}${pathSuffix}`,
    `${BASE}${pathSuffix}`,
    pathSuffix,
  ];
  const cookies = await mintSellerCookies(shop.email);
  const detail = await fetch(`${BASE}/dashboard/orders/${primary.id}`, {
    headers: { Cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") },
    redirect: "manual",
    cache: "no-store",
  });
  const detailHtml = await detail.text();
  const urlInDashboard = expectedCandidates.some((u) => detailHtml.includes(u));
  const dashboardPass =
    detail.status === 200 &&
    detailHtml.includes("Buyer tracking page") &&
    urlInDashboard;
  const messagesPass = sourceContainsTracking();
  record(
    "5. Tracking URL is in fulfil/dispatch WhatsApp copy and dashboard order detail",
    dashboardPass && messagesPass,
    `dashboard=${detail.status} urlInDashboard=${urlInDashboard} sourceMessages=${messagesPass}`,
  );

  console.log("\n========================================");
  const allPassed = results.every((r) => r.passed);
  console.log(allPassed ? "ALL TESTS PASSED" : "SOME TESTS FAILED");
  console.log("========================================");
  process.exitCode = allPassed ? 0 : 1;
  } finally {
    if (otherShop) {
      await deleteTestBusiness(admin, otherShop.business.id, {
        ownerUserId: otherShop.userId,
      });
    }
    if (shop) {
      await deleteTestBusiness(admin, shop.business.id, {
        ownerUserId: shop.userId,
      });
    }
  }
}

main().catch((err) => {
  console.error("FAILED:", err.message);
  process.exit(1);
});
