/**
 * Step 34b-2d — auto labels at cut-off + purchase lock.
 * Throwaway ZZ-TEST-AUTOLB-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Shippo TEST key only.
 * Pure checks always; DB checks skip until 20261220200000_auto_labels.sql.
 *
 *   npx --yes tsx scripts/verify-auto-labels.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { POST as autoLabelsPost } from "../src/app/api/cron/auto-labels/route.ts";
import { runAutoLabels } from "../src/lib/cron/auto-labels.ts";
import { shouldAutoBuyNow } from "../src/lib/orders/auto-label-schedule.ts";
import { buyOrderLabels } from "../src/lib/orders/buy-order-labels.ts";
import { packOrder, unpackOrder } from "../src/lib/orders/pack-order.ts";
import { purchaseLabel } from "../src/lib/shippo/client.ts";
import { notifySellerOfAutoLabels } from "../src/lib/support/notify-seller.ts";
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
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}
const shippoKey = process.env.SHIPPO_API_KEY?.trim() ?? "";
if (shippoKey && !shippoKey.startsWith("shippo_test_")) {
  console.error("Abort: SHIPPO_API_KEY must be a Shippo TEST key");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-AUTOLB-${tag}`;
const UK_DISPATCH = {
  dispatch_address_line1: "27 Old Gloucester Street",
  dispatch_city: "London",
  dispatch_postcode: "WC1N 3AX",
};
const UK_DELIVERY = {
  line1: "10 Downing Street",
  city: "London",
  postcode: "SW1A 2AA",
  country: "GB",
};
const DEFAULT_SCHEDULE = {
  dispatchDays: [1, 2, 3, 4, 5],
  cutoffHour: 15,
  handlingDays: 0,
};

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  sellerPhone: string;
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

function fakePhone(): string {
  return `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-autolb-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-autolb-${tag}-${suffix}@example.com`;
  const password = `ZzAutoLb-${tag}!aA1`;
  const sellerPhone = fakePhone();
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
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      ...UK_DISPATCH,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    email,
    password,
    businessId: business.id as string,
    sellerPhone,
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id, thread_id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  const threadIds = [
    ...new Set(
      (orders ?? [])
        .map((o) => (o as { thread_id?: string | null }).thread_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (threadIds.length) {
    await admin.from("messages").delete().in("thread_id", threadIds);
  }
  if (orderIds.length) {
    await admin.from("order_shipments").delete().in("order_id", orderIds);
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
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
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function signIn(shop: Shop): Promise<SupabaseClient> {
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error } = await client.auth.signInWithPassword({
    email: shop.email,
    password: shop.password,
  });
  if (error) throw error;
  return client;
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("labels_claimed_at, label_auto_failure, label_auto_notified_at")
    .limit(1);
  if (error) {
    console.warn("DB auto-label columns missing.", error.message);
    return false;
  }
  const { error: bizErr } = await admin
    .from("businesses")
    .select("auto_labels_enabled")
    .limit(1);
  if (bizErr) {
    console.warn("DB auto_labels_enabled missing.", bizErr.message);
    return false;
  }
  const { error: shipErr } = await admin.from("order_shipments").select("id").limit(1);
  if (shipErr) {
    console.warn("DB order_shipments missing.", shipErr.message);
    return false;
  }
  return true;
}

async function createCustomer(businessId: string) {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: "Auto Label Buyer",
      preferred_language: "en",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function createCatalog(businessId: string) {
  const { data: product, error: pErr } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: `ZZ Auto Tea ${tag}`,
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
      track_inventory: false,
      stock_quantity: 0,
      reserved_quantity: 0,
      weight_grams: 500,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return { variantId: variant.id as string };
}

async function createOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  packed: boolean,
) {
  const parcels = [{ size: "small", weightGrams: 500, units: 1 }];
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-AL${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: "delivery",
      delivery_service: "standard",
      delivery_fee_pence: 449,
      delivery_courier_cost_pence: 285,
      delivery_parcels: parcels,
      packed_at: packed ? new Date().toISOString() : null,
      packed_parcels: packed ? parcels : null,
      shipping_address: UK_DELIVERY,
    })
    .select("id, order_ref, status")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: businessId,
    product_variant_id: variantId,
    quantity: 1,
    unit_price_pence: 1500,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, status, packed_at, labels_claimed_at, label_auto_failure, label_auto_notified_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readShipments(orderId: string) {
  const { data, error } = await admin
    .from("order_shipments")
    .select("id, parcel_index, tracking_number")
    .eq("order_id", orderId);
  if (error) throw error;
  return data ?? [];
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
  return (data ?? [])
    .map((row) => String(row.normalised_text ?? ""))
    .filter((text) => /Labels bought|need your attention|Étiquettes achetées|demandent votre attention/.test(text));
}

function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

const HEARTBEAT_COLS = [
  "last_started_at",
  "last_success_at",
  "last_status",
  "last_error_summary",
  "consecutive_failures",
  "updated_at",
  "last_run_summary",
] as const;

type HeartbeatSnap = Record<string, unknown> | null;

async function snapshotHeartbeat(job: string): Promise<HeartbeatSnap> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .eq("job_name", job)
    .maybeSingle();
  if (error) throw error;
  return (data as Record<string, unknown> | null) ?? null;
}

async function restoreHeartbeat(job: string, snap: HeartbeatSnap) {
  if (!snap) {
    await admin.from("cron_heartbeats").delete().eq("job_name", job);
    return;
  }
  const { error } = await admin.from("cron_heartbeats").upsert(
    {
      job_name: snap.job_name,
      last_started_at: snap.last_started_at ?? null,
      last_success_at: snap.last_success_at ?? null,
      last_status: snap.last_status ?? null,
      last_error_summary: snap.last_error_summary ?? null,
      consecutive_failures: snap.consecutive_failures ?? null,
      updated_at: snap.updated_at ?? null,
      last_run_summary: snap.last_run_summary ?? null,
    },
    { onConflict: "job_name" },
  );
  if (error) throw error;
}

function heartbeatMatches(before: HeartbeatSnap, after: HeartbeatSnap): boolean {
  if (!before && !after) return true;
  if (!before || !after) return false;
  return HEARTBEAT_COLS.every(
    (col) => String(before[col] ?? "") === String(after[col] ?? ""),
  );
}

async function openSellerWindow(shop: Shop) {
  const now = new Date().toISOString();
  const { data } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (data?.id) {
    const { error } = await admin
      .from("customers")
      .update({ last_customer_message_at: now })
      .eq("id", data.id);
    if (error) throw error;
    return;
  }
  const { error } = await admin.from("customers").insert({
    business_id: shop.businessId,
    phone_e164: shop.sellerPhone,
    name: "Auto Label Seller",
    preferred_language: "en",
    last_customer_message_at: now,
  });
  if (error) throw error;
}

async function sellerTemplateKeys(shop: Shop): Promise<string[]> {
  const { data: customer } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (!customer) return [];
  const { data } = await admin
    .from("messages")
    .select("template_key, raw_payload, normalised_text")
    .eq("customer_id", customer.id)
    .eq("direction", "outbound");
  return (data ?? []).map((row) => {
    const payload = row.raw_payload as { template?: { key?: string }; template_key?: string } | null;
    return [
      String(row.template_key ?? ""),
      String(payload?.template_key ?? ""),
      String(payload?.template?.key ?? ""),
      String(row.normalised_text ?? ""),
    ].join("|");
  });
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 1;
  let heartbeatBefore: HeartbeatSnap = null;
  let heartbeatCaptured = false;

  try {
    check(
      "before cut-off false",
      shouldAutoBuyNow({
        now: new Date("2026-07-15T13:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === false,
    );
    check(
      "at cut-off true",
      shouldAutoBuyNow({
        now: new Date("2026-07-15T14:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === true,
    );
    check(
      "21:00 true",
      shouldAutoBuyNow({
        now: new Date("2026-07-15T20:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === true,
    );
    check(
      "22:00 false",
      shouldAutoBuyNow({
        now: new Date("2026-07-15T21:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === false,
    );
    check(
      "non-dispatch day false",
      shouldAutoBuyNow({
        now: new Date("2026-12-20T16:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === false,
    );
    check(
      "bank holiday Christmas 2026 false",
      shouldAutoBuyNow({
        now: new Date("2026-12-25T16:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === false,
    );
    check(
      "BST hour: 14:00 UTC is 15:00 London",
      shouldAutoBuyNow({
        now: new Date("2026-07-15T14:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === true &&
        shouldAutoBuyNow({
          now: new Date("2026-07-15T13:59:00.000Z"),
          schedule: DEFAULT_SCHEDULE,
        }) === false,
    );
    check(
      "GMT hour: 15:00 UTC is 15:00 London",
      shouldAutoBuyNow({
        now: new Date("2026-01-14T15:00:00.000Z"),
        schedule: DEFAULT_SCHEDULE,
      }) === true &&
        shouldAutoBuyNow({
          now: new Date("2026-01-14T14:00:00.000Z"),
          schedule: DEFAULT_SCHEDULE,
        }) === false,
    );
    check(
      "custom dispatch days Sunday only",
      shouldAutoBuyNow({
        now: new Date("2026-12-20T16:00:00.000Z"),
        schedule: { dispatchDays: [7], cutoffHour: 15, handlingDays: 0 },
      }) === true &&
        shouldAutoBuyNow({
          now: new Date("2026-12-21T16:00:00.000Z"),
          schedule: { dispatchDays: [7], cutoffHour: 15, handlingDays: 0 },
        }) === false,
    );

    heartbeatBefore = await snapshotHeartbeat("auto-labels");
    heartbeatCaptured = true;

    {
      const missing = await autoLabelsPost(
        new NextRequest("http://localhost/api/cron/auto-labels", {
          method: "POST",
        }),
      );
      const wrong = await autoLabelsPost(
        new NextRequest("http://localhost/api/cron/auto-labels", {
          method: "POST",
          headers: { "x-cron-secret": "definitely-not-the-secret" },
        }),
      );
      check(
        "cron route rejects missing/wrong CRON_SHARED_SECRET",
        missing.status === 401 && wrong.status === 401,
        `missing=${missing.status} wrong=${wrong.status}`,
      );
    }

    if (!(await columnsReady())) {
      skipped.push(
        "DB lock/cron checks skipped until 20261220200000_auto_labels.sql is applied",
      );
    } else if (!shippoKey) {
      skipped.push("Shippo lock/cron checks skipped: missing SHIPPO_API_KEY");
    } else {
      const shopA = await createShop("a");
      const shopB = await createShop("b");
      const shopC = await createShop("c");
      const shopD = await createShop("d");
      shops.push(shopA, shopB, shopC, shopD);
      await openSellerWindow(shopA);
      await openSellerWindow(shopB);
      await openSellerWindow(shopC);
      const clientA = await signIn(shopA);
      const customerA = await createCustomer(shopA.businessId);
      const customerB = await createCustomer(shopB.businessId);
      const customerC = await createCustomer(shopC.businessId);
      const catalogA = await createCatalog(shopA.businessId);
      const catalogB = await createCatalog(shopB.businessId);
      const catalogC = await createCatalog(shopC.businessId);
      const ids = [shopA.businessId, shopB.businessId, shopC.businessId];
      const windowNow = new Date("2026-07-15T15:00:00.000Z");
      const nextHour = new Date("2026-07-15T16:00:00.000Z");
      const beforeCutoff = new Date("2026-07-15T13:00:00.000Z");
      const holidayNow = new Date("2026-12-25T16:00:00.000Z");

      const lockOrder = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        true,
      );
      let purchaseCalls = 0;
      const delayedPurchase: typeof purchaseLabel = async (rateId, options) => {
        purchaseCalls += 1;
        await new Promise((resolveWait) => setTimeout(resolveWait, 250));
        return purchaseLabel(rateId, options);
      };
      const [firstLock, secondLock] = await Promise.all([
        buyOrderLabels({
          supabase: clientA,
          orderId: lockOrder.id as string,
          deps: { purchaseLabel: delayedPurchase },
        }),
        buyOrderLabels({
          supabase: clientA,
          orderId: lockOrder.id as string,
          deps: { purchaseLabel: delayedPurchase },
        }),
      ]);
      const lockShips = await readShipments(lockOrder.id as string);
      const lockAfter = await readOrder(lockOrder.id as string);
      const winners = [firstLock, secondLock].filter((row) => row.ok).length;
      const busy = [firstLock, secondLock].filter(
        (row) => !row.ok && row.reason === "already_in_progress",
      ).length;
      check(
        "two simultaneous buys purchase exactly once",
        winners === 1 &&
          busy === 1 &&
          purchaseCalls === 1 &&
          lockShips.length === 1,
        JSON.stringify({ winners, busy, purchaseCalls, lockShips: lockShips.length }),
      );
      check(
        "claim released after success",
        lockAfter?.labels_claimed_at == null,
        String(lockAfter?.labels_claimed_at),
      );

      const failLock = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        true,
      );
      const failedBuy = await buyOrderLabels({
        supabase: clientA,
        orderId: failLock.id as string,
        deps: {
          chooseRate: () => ({ ok: false, reason: "label_cost_too_high" }),
        },
      });
      const failAfter = await readOrder(failLock.id as string);
      check(
        "claim released after failure",
        !failedBuy.ok && failAfter?.labels_claimed_at == null,
        JSON.stringify({ failedBuy, claimed: failAfter?.labels_claimed_at }),
      );
      await admin
        .from("orders")
        .update({ packed_at: null, packed_parcels: null })
        .eq("id", failLock.id);

      const stale = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        true,
      );
      await admin
        .from("orders")
        .update({
          labels_claimed_at: new Date(Date.now() - 6 * 60 * 1000).toISOString(),
        })
        .eq("id", stale.id);
      const takeover = await buyOrderLabels({
        supabase: clientA,
        orderId: stale.id as string,
      });
      const staleAfter = await readOrder(stale.id as string);
      check(
        "claim older than 5 minutes is taken over",
        takeover.ok && staleAfter?.status === "DISPATCHED",
        JSON.stringify({ takeover, status: staleAfter?.status }),
      );

      const packed = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        true,
      );
      const unpacked = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        false,
      );
      const firstRun = await runAutoLabels(admin, {
        now: windowNow,
        businessIds: [shopA.businessId],
      });
      const packedAfter = await readOrder(packed.id as string);
      const unpackedAfter = await readOrder(unpacked.id as string);
      const packedShips = await readShipments(packed.id as string);
      const toldOnce = await sellerTexts(shopA);
      check(
        "packed order in window labelled and DISPATCHED, seller told once",
        packedAfter?.status === "DISPATCHED" &&
          packedShips.length === 1 &&
          toldOnce.length === 1 &&
          /Labels bought for 1 order/.test(toldOnce[0] ?? ""),
        JSON.stringify({
          status: packedAfter?.status,
          ships: packedShips.length,
          told: toldOnce.length,
          firstRun,
        }),
      );
      check(
        "unpacked order untouched",
        unpackedAfter?.status === "PAID" && unpackedAfter?.packed_at == null,
      );

      const secondRun = await runAutoLabels(admin, {
        now: nextHour,
        businessIds: [shopA.businessId],
      });
      const packedAgain = await readShipments(packed.id as string);
      const toldAgain = await sellerTexts(shopA);
      check(
        "next hour buys nothing twice and sends no second message",
        packedAgain.length === 1 &&
          toldAgain.length === 1 &&
          secondRun.ordersBought === 0,
        JSON.stringify({ secondRun, ships: packedAgain.length, told: toldAgain.length }),
      );

      await admin
        .from("businesses")
        .update({ auto_labels_enabled: false })
        .eq("id", shopB.businessId);
      const disabledOrder = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        true,
      );
      await runAutoLabels(admin, {
        now: windowNow,
        businessIds: [shopB.businessId],
      });
      const disabledAfter = await readOrder(disabledOrder.id as string);
      check(
        "auto_labels_enabled false leaves order untouched",
        disabledAfter?.status === "PAID",
      );
      await admin
        .from("businesses")
        .update({ auto_labels_enabled: true })
        .eq("id", shopB.businessId);

      const outsideOrder = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        true,
      );
      await runAutoLabels(admin, {
        now: beforeCutoff,
        businessIds: [shopB.businessId],
      });
      const outsideAfter = await readOrder(outsideOrder.id as string);
      await runAutoLabels(admin, {
        now: holidayNow,
        businessIds: [shopB.businessId],
      });
      const holidayAfter = await readOrder(outsideOrder.id as string);
      check(
        "outside window / bank holiday leaves order untouched",
        outsideAfter?.status === "PAID" && holidayAfter?.status === "PAID",
      );

      const failing = await createOrder(
        shopC.businessId,
        customerC,
        catalogC.variantId,
        true,
      );
      const failRun = await runAutoLabels(admin, {
        now: windowNow,
        businessIds: [shopC.businessId],
        deps: {
          chooseRate: () => ({ ok: false, reason: "label_cost_too_high" }),
        },
      });
      const failRow = await readOrder(failing.id as string);
      const failTold = await sellerTexts(shopC);
      check(
        "failing order stores label_auto_failure and seller told once",
        failRow?.label_auto_failure === "label_cost_too_high" &&
          failTold.length === 1 &&
          failRun.failures === 1,
        JSON.stringify({ failRow, failTold: failTold.length, failRun }),
      );
      check(
        "success sets label_auto_notified_at",
        Boolean(failRow?.label_auto_notified_at),
        String(failRow?.label_auto_notified_at),
      );
      const failAgain = await runAutoLabels(admin, {
        now: nextHour,
        businessIds: [shopC.businessId],
        deps: {
          chooseRate: () => ({ ok: false, reason: "label_cost_too_high" }),
        },
      });
      const failToldAgain = await sellerTexts(shopC);
      check(
        "next run does not re-buy or re-notify permanent failure",
        failAgain.ordersTried === 0 && failToldAgain.length === 1,
        JSON.stringify({ failAgain, told: failToldAgain.length }),
      );

      const unpackedFail = await unpackOrder({
        supabase: await signIn(shopC),
        orderId: failing.id as string,
      });
      const repacked = await packOrder({
        supabase: await signIn(shopC),
        orderId: failing.id as string,
      });
      const cleared = await readOrder(failing.id as string);
      check(
        "re-pack clears the failure",
        unpackedFail.ok &&
          repacked.ok &&
          cleared?.label_auto_failure == null,
        JSON.stringify({ unpackedFail, repacked, cleared }),
      );
      const retryFail = await runAutoLabels(admin, {
        now: windowNow,
        businessIds: [shopC.businessId],
        deps: {
          chooseRate: () => ({ ok: false, reason: "label_cost_too_high" }),
        },
      });
      check(
        "next run tries again after re-pack",
        retryFail.ordersTried === 1 && retryFail.failures === 1,
        JSON.stringify(retryFail),
      );

      await admin
        .from("orders")
        .update({ packed_at: null, packed_parcels: null, label_auto_failure: null })
        .eq("id", failing.id);

      const budgetA = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        true,
      );
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      const budgetB = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        true,
      );
      const tiny = await runAutoLabels(admin, {
        now: windowNow,
        businessIds: [shopB.businessId],
        timeBudgetMs: 1,
        buyOne: async (params) => {
          await new Promise((resolveWait) => setTimeout(resolveWait, 30));
          return buyOrderLabels(params);
        },
      });
      const leftoverFirst = [budgetA, budgetB, outsideOrder].filter(Boolean);
      const afterTiny = await Promise.all(
        leftoverFirst.map((row) => readOrder(row.id as string)),
      );
      const stillPaid = afterTiny.filter((row) => row?.status === "PAID").length;
      check(
        "tiny time budget leaves leftover orders",
        tiny.skippedByBudget >= 1 && stillPaid >= 1,
        JSON.stringify({ tiny, stillPaid }),
      );
      const catchUp = await runAutoLabels(admin, {
        now: nextHour,
        businessIds: [shopB.businessId],
      });
      const afterCatch = await Promise.all(
        [budgetA, budgetB, outsideOrder].map((row) => readOrder(row.id as string)),
      );
      check(
        "next run picks up leftover orders",
        afterCatch.every((row) => row?.status === "DISPATCHED") &&
          catchUp.ordersBought >= 1,
        JSON.stringify({ catchUp, afterCatch }),
      );

      const shopAFail = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        true,
      );
      const shopBOk = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        true,
      );
      const isolated = await createOrder(
        shopC.businessId,
        customerC,
        catalogC.variantId,
        true,
      );
      const mixed = await runAutoLabels(admin, {
        now: windowNow,
        businessIds: [shopA.businessId, shopB.businessId],
        buyOne: async (params) => {
          if (params.orderId === shopAFail.id) {
            return {
              ok: false,
              bought: 0,
              total: 1,
              failedIndex: 0,
              reason: "label_cost_too_high",
            };
          }
          return buyOrderLabels(params);
        },
      });
      const aAfter = await readOrder(shopAFail.id as string);
      const bAfter = await readOrder(shopBOk.id as string);
      const cAfter = await readOrder(isolated.id as string);
      check(
        "one shop's failure never stops another shop",
        aAfter?.label_auto_failure === "label_cost_too_high" &&
          bAfter?.status === "DISPATCHED",
        JSON.stringify({ mixed, a: aAfter?.label_auto_failure, b: bAfter?.status }),
      );
      check(
        "another shop's orders never touched by this shop's run",
        cAfter?.status === "PAID",
        String(cAfter?.status),
      );
      check(
        "heartbeat counts correct",
        mixed.shopsChecked === 2 &&
          mixed.ordersTried >= 2 &&
          mixed.ordersBought >= 1 &&
          mixed.parcelsBought >= 1 &&
          mixed.failures >= 1,
        JSON.stringify(mixed),
      );

      const customerD = await createCustomer(shopD.businessId);
      const catalogD = await createCatalog(shopD.businessId);
      const retryOrder = await createOrder(
        shopD.businessId,
        customerD,
        catalogD.variantId,
        true,
      );
      const retryNow = [
        windowNow,
        nextHour,
        new Date("2026-07-15T17:00:00.000Z"),
        new Date("2026-07-15T18:00:00.000Z"),
      ];
      const retryFails: Array<{
        notified: string | null;
        failure: string | null;
        told: number;
      }> = [];
      for (const at of retryNow) {
        await runAutoLabels(admin, {
          now: at,
          businessIds: [shopD.businessId],
          deps: {
            chooseRate: () => ({ ok: false, reason: "label_cost_too_high" }),
          },
        });
        const row = await readOrder(retryOrder.id as string);
        retryFails.push({
          notified: (row?.label_auto_notified_at as string | null) ?? null,
          failure: (row?.label_auto_failure as string | null) ?? null,
          told: (await sellerTexts(shopD)).length,
        });
      }
      check(
        "notify failure leaves label_auto_notified_at null and retries up to 3 attempts then stops",
        retryFails[0]?.notified == null &&
          retryFails[0]?.failure === "label_cost_too_high#1" &&
          retryFails[1]?.notified == null &&
          retryFails[1]?.failure === "label_cost_too_high#2" &&
          retryFails[2]?.notified == null &&
          retryFails[2]?.failure === "label_cost_too_high#3" &&
          retryFails[3]?.notified == null &&
          retryFails[3]?.failure === "label_cost_too_high#3" &&
          retryFails.every((row) => row.told === 0),
        JSON.stringify(retryFails),
      );

      const outsideNotify = await notifySellerOfAutoLabels({
        businessId: shopD.businessId,
        lang: "en",
        boughtOrders: 1,
        boughtParcels: 1,
        attention: [],
        dashboardUrl: "https://jelillow.com/dashboard/orders?status=to_pack",
        supabase: admin,
      });
      const keys = (
        await Promise.all(shops.map((shop) => sellerTemplateKeys(shop)))
      ).flat();
      const usedWrong = keys.some((row) =>
        row.includes("seller_needs_attention"),
      );
      check(
        "wrong seller_needs_attention template is never used",
        outsideNotify.ok === false &&
          outsideNotify.reason === "outside_window_or_failed" &&
          !usedWrong,
        JSON.stringify({ outsideNotify, usedWrong, keys }),
      );

      void ids;
    }
  } catch (err) {
    console.error("verify-auto-labels crashed:", err);
    exitCode = 1;
  } finally {
    if (heartbeatCaptured) {
      try {
        await restoreHeartbeat("auto-labels", heartbeatBefore);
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
      const heartbeatAfter = await snapshotHeartbeat("auto-labels");
      check(
        "heartbeat row restored after the run",
        heartbeatMatches(heartbeatBefore, heartbeatAfter),
        JSON.stringify({ before: heartbeatBefore, after: heartbeatAfter }),
      );
    } catch (e) {
      fail(
        "heartbeat row restored after the run",
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
  );
  if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed === 0 && exitCode !== 1) exitCode = 0;
  else exitCode = 1;

  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
