/**
 * Step 44 — fetchAllRows pages past the PostgREST 1000-row cap.
 * Throwaway ZZ-TEST-CAPS-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 *
 *   npx --yes tsx scripts/verify-fetch-all-caps.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fetchSellerAttention } from "../src/lib/dashboard/seller-attention.ts";
import { listToPackOrders } from "../src/lib/orders/pack-order.ts";
import { loadCatalogForExport } from "../src/lib/products/csv-export.ts";
import { POSTGREST_PAGE } from "../src/lib/pagination.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { fetchAllRows } from "../src/lib/supabase/fetch-all.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const BULK = 1050;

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
const NAME = `ZZ-TEST-CAPS-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];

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

let fakePhoneSeq = 800;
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

async function leftoverCapsShops() {
  const { data, error } = await admin
    .from("businesses")
    .select("id, slug, name, owner_user_id")
    .like("slug", "zz-test-caps-%");
  if (error) throw error;
  return (data ?? []) as Array<{
    id: string;
    slug: string;
    name: string;
    owner_user_id: string;
  }>;
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-caps-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-caps-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzCaps-${tag}!aA1`,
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
    businessId: business.id as string,
    slug: business.slug as string,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG || shop.slug.startsWith("herbal")) {
    throw new Error("refusing to delete pilot");
  }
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

function fakePages(total: number) {
  const all = Array.from({ length: total }, (_, i) => ({ id: i }));
  return async (from: number, to: number) => ({
    data: all.slice(from, to + 1),
    error: null,
  });
}

async function seedCatalog(
  businessId: string,
  fromIndex: number,
  count: number,
) {
  const products = Array.from({ length: count }, (_, i) => {
    const n = fromIndex + i;
    return {
      id: randomUUID(),
      business_id: businessId,
      name: `Cap Product ${String(n).padStart(4, "0")}`,
      price_pence: 1000,
      active: true,
    };
  });
  await insertChunks("products", products);
  await insertChunks(
    "product_variants",
    products.map((product) => ({
      id: randomUUID(),
      business_id: businessId,
      product_id: product.id,
      label: "Default",
      stock_quantity: 0,
      reserved_quantity: 0,
      track_inventory: true,
      low_stock_threshold: 5,
    })),
  );
  return products;
}

async function seedToPackOrders(
  shop: Shop,
  customerId: string,
  variantId: string,
  fromIndex: number,
  count: number,
) {
  const orders = Array.from({ length: count }, () => {
    return {
      id: randomUUID(),
      business_id: shop.businessId,
      customer_id: customerId,
      channel: "storefront",
      status: "PAID",
      total_pence: 1000,
      refunded_amount_pence: 0,
      order_ref: `TF-CP${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: "delivery",
      delivery_fee_pence: 350,
    };
  });
  await insertChunks("orders", orders);
  await insertChunks(
    "order_items",
    orders.map((order) => ({
      order_id: order.id,
      business_id: shop.businessId,
      product_variant_id: variantId,
      quantity: 1,
      unit_price_pence: 1000,
    })),
  );
}

async function attentionLowStock(businessId: string) {
  const items = await fetchSellerAttention(admin, {
    id: businessId,
    stripe_connected_account_id: null,
    stripe_charges_enabled: null,
    stripe_transfers_capability_active: null,
  });
  return items.find((item) => item.kind === "low_stock")?.count ?? 0;
}

const CONVERTED_FILES = [
  "src/app/dashboard/analytics/page.tsx",
  "src/app/dashboard/performance/page.tsx",
  "src/lib/dashboard/seller-attention.ts",
  "src/lib/orders/pack-order.ts",
  "src/app/dashboard/products/page.tsx",
  "src/app/dashboard/orders/page.tsx",
  "src/app/dashboard/customers/[customerId]/page.tsx",
  "src/lib/products/csv-export.ts",
  "src/lib/privacy/export-seller-data.ts",
  "src/app/dashboard/disputes/page.tsx",
];

function convertedQueriesHaveOrder(): { ok: boolean; count: number; missing: string[] } {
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
    const leftovers = await leftoverCapsShops();
    for (const row of leftovers) {
      if (row.slug === PILOT_SLUG) continue;
      await deleteShop({
        userId: row.owner_user_id,
        businessId: row.id,
        slug: row.slug,
      });
    }

    for (const total of [0, 999, 1000, 1001, 2500]) {
      const { rows, error } = await fetchAllRows(fakePages(total));
      const ids = rows.map((row) => row.id);
      const unique = new Set(ids);
      const ordered = ids.every((id, i) => id === i);
      check(
        `a. fetchAllRows ${total} rows`,
        error === null &&
          rows.length === total &&
          unique.size === total &&
          ordered,
        JSON.stringify({ total, got: rows.length, error }),
      );
    }
    const failed = await fetchAllRows(async () => ({
      data: null,
      error: { message: "boom" },
    }));
    check(
      "a. fetchAllRows error path",
      failed.rows.length === 0 && failed.error === "boom",
      JSON.stringify(failed),
    );
    check("a. POSTGREST_PAGE is 1000", POSTGREST_PAGE === 1000);

    const shop = await createShop();
    shops.push(shop);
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

    const smallProducts = await seedCatalog(shop.businessId, 1, 3);
    const firstVariant = await admin
      .from("product_variants")
      .select("id")
      .eq("product_id", smallProducts[0]!.id)
      .single();
    if (firstVariant.error) throw firstVariant.error;
    await seedToPackOrders(
      shop,
      customer.id as string,
      firstVariant.data.id as string,
      1,
      3,
    );

    const smallCatalog = await timed("c catalog", () =>
      loadCatalogForExport(admin, shop.businessId),
    );
    const smallPack = await timed("c to-pack", () =>
      listToPackOrders(admin, shop.businessId),
    );
    const smallLow = await timed("c low-stock", () =>
      attentionLowStock(shop.businessId),
    );
    check(
      "c. small loadCatalogForExport",
      smallCatalog.length === 3,
      `got ${smallCatalog.length}`,
    );
    check(
      "c. small listToPackOrders",
      smallPack.ok && smallPack.orders.length === 3,
      JSON.stringify(smallPack.ok ? smallPack.orders.length : smallPack),
    );
    check("c. small fetchSellerAttention low_stock", smallLow === 3, `got ${smallLow}`);

    await timed("seed bulk catalog", () =>
      seedCatalog(shop.businessId, 4, BULK - 3),
    );
    await timed("seed bulk orders", () =>
      seedToPackOrders(
        shop,
        customer.id as string,
        firstVariant.data.id as string,
        4,
        BULK - 3,
      ),
    );

    const bulkCatalog = await timed("b catalog", () =>
      loadCatalogForExport(admin, shop.businessId),
    );
    const bulkPack = await timed("b to-pack", () =>
      listToPackOrders(admin, shop.businessId),
    );
    const bulkLow = await timed("b low-stock", () =>
      attentionLowStock(shop.businessId),
    );
    check(
      "b. loadCatalogForExport counts 1050 products",
      bulkCatalog.length === BULK,
      `got ${bulkCatalog.length}`,
    );
    check(
      "b. listToPackOrders counts 1050 orders",
      bulkPack.ok && bulkPack.orders.length === BULK,
      JSON.stringify(bulkPack.ok ? bulkPack.orders.length : bulkPack),
    );
    check(
      "b. fetchSellerAttention low_stock counts 1050 variants",
      bulkLow === BULK,
      `got ${bulkLow}`,
    );

    const orderCheck = convertedQueriesHaveOrder();
    check(
      "d. every converted fetchAllRows query has ORDER BY",
      orderCheck.ok,
      JSON.stringify(orderCheck),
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
  console.log(`\nNUMBERS: ${passed} passed / ${failed} failed / 0 skipped`);
  console.log(`elapsed_ms=${elapsed}`);
  if (failed) process.exit(1);
}

await main();
