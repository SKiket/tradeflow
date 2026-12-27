/**
 * Step 44b — background jobs and seller bulk actions past the 1000-row cap.
 * Throwaway ZZ-TEST-CAPSB-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 * Never runs an unscoped cron against real data.
 *
 *   npx --yes tsx scripts/verify-fetch-all-caps-b.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { listPendingOrders } from "../src/lib/cron/auto-labels.ts";
import { loadPaymentChaseCandidates } from "../src/lib/cron/payment-chase.ts";
import { listShopOrders } from "../src/lib/cron/pack-reminders.ts";
import { listPackedReadyOrderIds } from "../src/lib/orders/buy-labels.ts";
import { packAll } from "../src/lib/orders/pack-order.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const BULK = 1050;
const QUOTE = [{ size: "small", weightGrams: 500, units: 1 }];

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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-CAPSB-${tag}`;

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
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
function skip(name: string, detail = "") {
  skipped.push(name);
  console.log(`SKIP  ${name}${detail ? ` — ${detail}` : ""}`);
}

let fakePhoneSeq = 700;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq).padStart(3, "0")}`;
}

async function insertChunks(
  table: string,
  rows: Record<string, unknown>[],
  size = 200,
) {
  for (let i = 0; i < rows.length; i += size) {
    const { error } = await admin.from(table).insert(rows.slice(i, i + size));
    if (error) throw error;
  }
}

async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  const result = await fn();
  const ms = Date.now() - t0;
  if (ms > 120_000) {
    throw new Error(`${name} exceeded 120s (${ms}ms)`);
  }
  return result;
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-capsb-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-capsb-${tag}@example.com`;
  const password = `ZzCapsB-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: created.user.id,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: fakePhone(),
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
    throw bErr;
  }
  return {
    userId: created.user.id,
    email,
    password,
    businessId: business.id as string,
    slug: business.slug as string,
  };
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

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG || shop.slug.startsWith("herbal")) {
    throw new Error("refusing to delete pilot");
  }
  await admin
    .from("order_status_history")
    .delete()
    .eq("business_id", shop.businessId);
  await admin.from("order_items").delete().eq("business_id", shop.businessId);
  await admin.from("orders").delete().eq("business_id", shop.businessId);
  await admin
    .from("inventory_movements")
    .delete()
    .eq("business_id", shop.businessId);
  await admin.from("analytics_cache").delete().eq("business_id", shop.businessId);
  await admin.from("product_variants").delete().eq("business_id", shop.businessId);
  await admin.from("products").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function leftoverShops() {
  const { data, error } = await admin
    .from("businesses")
    .select("id, slug, owner_user_id")
    .like("slug", "zz-test-capsb-%");
  if (error) throw error;
  return (data ?? []) as Array<{
    id: string;
    slug: string;
    owner_user_id: string;
  }>;
}

function orderRef(): string {
  return `TF-CB${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

async function seedAwaiting(
  shop: Shop,
  customerId: string,
  count: number,
) {
  const orders = Array.from({ length: count }, () => ({
    id: randomUUID(),
    business_id: shop.businessId,
    customer_id: customerId,
    channel: "storefront",
    status: "AWAITING_PAYMENT",
    total_pence: 1000,
    refunded_amount_pence: 0,
    order_ref: orderRef(),
    delivery_method: "collect",
  }));
  await insertChunks("orders", orders);
  await insertChunks(
    "order_status_history",
    orders.map((order) => ({
      order_id: order.id,
      business_id: shop.businessId,
      from_status: "PENDING_CONFIRMATION",
      to_status: "AWAITING_PAYMENT",
    })),
  );
  return orders.map((order) => order.id);
}

async function seedPaid(
  shop: Shop,
  customerId: string,
  count: number,
  packed: boolean,
) {
  const packedAt = packed ? new Date().toISOString() : null;
  const orders = Array.from({ length: count }, () => ({
    id: randomUUID(),
    business_id: shop.businessId,
    customer_id: customerId,
    channel: "storefront",
    status: "PAID",
    total_pence: 1000,
    refunded_amount_pence: 0,
    order_ref: orderRef(),
    delivery_method: "delivery",
    delivery_fee_pence: 350,
    delivery_parcels: QUOTE,
    packed_at: packedAt,
    packed_parcels: packed ? QUOTE : null,
  }));
  await insertChunks("orders", orders);
  return orders.map((order) => order.id);
}

const CONVERTED_FILES = [
  "src/lib/cron/payment-chase.ts",
  "src/lib/cron/analytics-aggregate.ts",
  "src/lib/cron/auto-labels.ts",
  "src/lib/cron/pack-reminders.ts",
  "src/lib/cron/low-stock-alerts.ts",
  "src/lib/orders/pack-order.ts",
  "src/lib/orders/buy-labels.ts",
  "src/app/api/orders/labels/print/route.ts",
  "src/lib/orders/today-dispatched-ids.ts",
];

function convertedQueriesHaveOrder(): {
  ok: boolean;
  count: number;
  missing: string[];
} {
  let count = 0;
  const missing: string[] = [];
  for (const file of CONVERTED_FILES) {
    const text = readFileSync(resolve(root, file), "utf8");
    const parts = text.split("fetchAllRows");
    for (let i = 1; i < parts.length; i += 1) {
      const chunk = parts[i]!.slice(0, 1600);
      if (!/^\s*[<(]/.test(chunk)) continue;
      if (!chunk.includes(".from(")) continue;
      count += 1;
      if (!chunk.includes(".order(")) missing.push(`${file}#${i}`);
    }
  }
  return { ok: missing.length === 0 && count > 0, count, missing };
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];

  try {
    for (const row of await leftoverShops()) {
      if (row.slug === PILOT_SLUG) continue;
      await deleteShop({
        userId: row.owner_user_id,
        email: "",
        password: "",
        businessId: row.id,
        slug: row.slug,
      });
    }

    const shop = await createShop();
    shops.push(shop);
    const seller = await signIn(shop);
    const { data: customer, error: cErr } = await admin
      .from("customers")
      .insert({
        business_id: shop.businessId,
        phone_e164: fakePhone(),
        name: `${NAME} buyer`,
        preferred_language: "en",
      })
      .select("id")
      .single();
    if (cErr) throw cErr;
    const customerId = customer.id as string;

    await seedAwaiting(shop, customerId, 3);
    await seedPaid(shop, customerId, 3, true);
    await seedPaid(shop, customerId, 3, false);

    const smallChase = await timed("b payment-chase small", () =>
      loadPaymentChaseCandidates(admin, shop.businessId),
    );
    const smallPending = await timed("b auto-labels small", () =>
      listPendingOrders(admin, shop.businessId),
    );
    const smallReady = await timed("b buy-labels small", () =>
      listPackedReadyOrderIds(seller),
    );
    const smallPackList = await timed("b pack-reminders small", () =>
      listShopOrders(admin, shop.businessId),
    );
    check(
      "b. small loadPaymentChaseCandidates",
      smallChase.length === 3,
      `got ${smallChase.length}`,
    );
    check(
      "b. small listPendingOrders",
      smallPending.length === 3,
      `got ${smallPending.length}`,
    );
    check(
      "b. small listPackedReadyOrderIds",
      smallReady.length === 3,
      `got ${smallReady.length}`,
    );
    check(
      "b. small listShopOrders",
      smallPackList.length === 3,
      `got ${smallPackList.length}`,
    );

    const smallPack = await timed("b packAll small", () =>
      packAll({ supabase: seller }),
    );
    check(
      "b. small packAll packs 3",
      smallPack.ok && smallPack.packed === 3,
      JSON.stringify(smallPack.ok ? smallPack.packed : smallPack),
    );

    await timed("seed awaiting bulk", () =>
      seedAwaiting(shop, customerId, BULK - 3),
    );
    await timed("seed packed bulk", () =>
      seedPaid(shop, customerId, BULK - 3, true),
    );
    await timed("seed unpacked bulk", () =>
      seedPaid(shop, customerId, BULK, false),
    );

    const bulkChase = await timed("a payment-chase bulk", () =>
      loadPaymentChaseCandidates(admin, shop.businessId),
    );
    const bulkPending = await timed("a auto-labels bulk", () =>
      listPendingOrders(admin, shop.businessId),
    );
    const bulkReady = await timed("a buy-labels bulk", () =>
      listPackedReadyOrderIds(seller),
    );
    const bulkPackList = await timed("a pack-reminders bulk", () =>
      listShopOrders(admin, shop.businessId),
    );
    check(
      "a. loadPaymentChaseCandidates sees 1050",
      bulkChase.length === BULK,
      `got ${bulkChase.length}`,
    );
    check(
      "a. listPendingOrders sees 1053 packed after small packAll",
      bulkPending.length === BULK + 3,
      `got ${bulkPending.length}`,
    );
    check(
      "a. listPackedReadyOrderIds sees 1053 packed after small packAll",
      bulkReady.length === BULK + 3,
      `got ${bulkReady.length}`,
    );
    check(
      "a. listShopOrders sees 1050 unpacked",
      bulkPackList.length === BULK,
      `got ${bulkPackList.length}`,
    );
    check(
      "d. payment-chase .in() history round-trip 1050 ids",
      bulkChase.length === BULK &&
        bulkChase.every((row) => row.business_id === shop.businessId),
      `got ${bulkChase.length}`,
    );

    const bulkPack = await timed("c packAll 1050", () =>
      packAll({ supabase: seller }),
    );
    const packedAfter = await timed("c packed count", () =>
      listPackedReadyOrderIds(seller),
    );
    const unpackedAfter = await timed("c unpacked count", () =>
      listShopOrders(admin, shop.businessId),
    );
    check(
      "c. packAll processes 1050 unpacked orders once",
      bulkPack.ok &&
        bulkPack.packed === BULK &&
        packedAfter.length === BULK + 3 + BULK &&
        unpackedAfter.length === 0,
      JSON.stringify({
        packed: bulkPack.ok ? bulkPack.packed : bulkPack,
        packedAfter: packedAfter.length,
        unpackedAfter: unpackedAfter.length,
      }),
    );
    const secondPack = await timed("c packAll second pass", () =>
      packAll({ supabase: seller }),
    );
    check(
      "c. packAll second pass packs none",
      secondPack.ok && secondPack.packed === 0,
      JSON.stringify(secondPack.ok ? secondPack.packed : secondPack),
    );

    const orderCheck = convertedQueriesHaveOrder();
    check(
      "e. every converted fetchAllRows query has ORDER BY",
      orderCheck.ok,
      JSON.stringify(orderCheck),
    );

    skip(
      "f. cron_heartbeats snapshot/restore",
      "no check touched a cron route or cron_heartbeats",
    );
  } catch (error) {
    fail(
      "verify crashed",
      error instanceof Error
        ? error.message
        : JSON.stringify(error, Object.getOwnPropertyNames(error as object)),
    );
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((error) => {
        console.error(
          "cleanup failed",
          error instanceof Error ? error.message : String(error),
        );
      });
    }
  }

  const elapsed = Date.now() - started;
  if (elapsed > 300_000) {
    fail("verify exceeded 5 minutes", `elapsed_ms=${elapsed}`);
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nNUMBERS: ${passed} passed / ${failed} failed / ${skipped.length} skipped`,
  );
  console.log(`elapsed_ms=${elapsed}`);
  if (failed) process.exit(1);
}

await main();
