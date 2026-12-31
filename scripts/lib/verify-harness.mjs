/**
 * Shared helpers for verify scripts (Step 22c).
 * Import from scripts with: import { ... } from "./lib/verify-harness.mjs"
 */
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SEED_TAG = "[order_parse_seed]";
const PILOT_NAME = "Herbal Tisane Shop";
const PILOT_SLUG = "herbal-tisane-shop";

/** Cached pilot business id (loaded once per process). */
let cachedPilotId = undefined;

export function loadVerifyEnv() {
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
  for (const [k, v] of Object.entries(env)) {
    if (!process.env[k]) process.env[k] = v;
  }
  // Never hit real Twilio from verifies.
  process.env.TWILIO_DRY_RUN = "true";
  delete process.env.TWILIO_SIMULATE_ERROR;
  delete process.env.FORCE_REAL_SEND;
  return env;
}

export function newRunId(prefix = "vf") {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
}

export async function getPilotBusinessId(admin) {
  if (cachedPilotId !== undefined) return cachedPilotId;
  const { data } = await admin
    .from("businesses")
    .select("id")
    .eq("slug", PILOT_SLUG)
    .maybeSingle();
  cachedPilotId = data?.id ?? null;
  return cachedPilotId;
}

/**
 * Throws if businessId is the pilot. Call before inserts/updates that target a shop.
 * Scripts that still need the Twilio-mapped sandbox must pass
 * createAdmin({ allowPilotWrites: true }) and are reported in Step 23c.
 */
export async function assertNotPilotBusiness(
  admin,
  businessId,
  context = "write",
) {
  if (!businessId) return;
  const pilotId = await getPilotBusinessId(admin);
  if (pilotId && businessId === pilotId) {
    throw new Error(
      `Verify must not write to pilot business ${PILOT_SLUG} (${context})`,
    );
  }
}

/**
 * Pilot writes are never allowed from verify scripts.
 * allowPilotWrites is ignored so leftover callers cannot mutate the live shop.
 */
export function createAdmin(options = {}) {
  loadVerifyEnv();
  if (options.allowPilotWrites === true) {
    console.warn(
      `[verify-harness] allowPilotWrites is ignored — ${PILOT_SLUG} is read-only`,
    );
  }
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  client.__allowPilotWrites = false;

  const originalFrom = client.from.bind(client);
  client.from = (table) => {
    const builder = originalFrom(table);
    for (const method of ["insert", "upsert"]) {
      const original = builder[method].bind(builder);
      builder[method] = (payload) => {
        const rows = Array.isArray(payload) ? payload : payload ? [payload] : [];
        for (const row of rows) {
          if (
            row &&
            typeof row === "object" &&
            typeof row.business_id === "string" &&
            cachedPilotId &&
            row.business_id === cachedPilotId
          ) {
            throw new Error(
              `Verify must not write to pilot business ${PILOT_SLUG} (${table}.${method})`,
            );
          }
        }
        return original(payload);
      };
    }
    return builder;
  };

  void getPilotBusinessId(client);
  return client;
}

/** Read an order's buyer tracking token (service role). */
export async function trackingTokenFor(admin, orderRef) {
  const { data, error } = await admin
    .from("orders")
    .select("tracking_token")
    .eq("order_ref", orderRef)
    .single();
  if (error || !data?.tracking_token) {
    throw new Error(`tracking_token missing for ${orderRef}: ${error?.message ?? "empty"}`);
  }
  return data.tracking_token;
}

/** Tokenised path for /t/<ref>, its return slip, or the return API. */
export async function trackingPath(admin, orderRef, kind = "page") {
  const ref = encodeURIComponent(orderRef);
  const k = encodeURIComponent(await trackingTokenFor(admin, orderRef));
  if (kind === "slip") return `/t/${ref}/return-slip?k=${k}`;
  if (kind === "api") return `/api/t/${ref}/return?k=${k}`;
  return `/t/${ref}?k=${k}`;
}

export function hashTag(runId) {
  return createHash("sha1").update(runId).digest("hex").slice(0, 10);
}

/** Mock UK phone in the reserved range +447700900000–+447700900999. */
export function phoneFromRunId(runId, slot = 0) {
  const n = Number.parseInt(hashTag(`${runId}:${slot}`).slice(0, 6), 16);
  return `+447700900${String(n % 1000).padStart(3, "0")}`;
}

/** Cascade-delete orders (and refunds/fraud/items/history); null out disputes. */
export async function deleteOrdersByIds(admin, orderIds) {
  const ids = (orderIds ?? []).filter(Boolean);
  if (!ids.length) return 0;
  const CHUNK = 200;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    await admin.from("order_refunds").delete().in("order_id", slice);
    await admin.from("fraud_warnings").delete().in("order_id", slice);
    await admin.from("disputes").update({ order_id: null }).in("order_id", slice);
    await admin.from("order_items").delete().in("order_id", slice);
    await admin.from("order_status_history").delete().in("order_id", slice);
    await admin.from("orders").delete().in("id", slice);
  }
  return ids.length;
}

/** Delete orders for a buyer phone on a business, including refunds/history. */
export async function cleanBuyerOrders(admin, businessId, phoneE164) {
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", businessId)
    .eq("phone_e164", phoneE164);
  const ids = (customers ?? []).map((c) => c.id);
  if (!ids.length) return { customers: 0, orders: 0 };

  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", businessId)
    .in("customer_id", ids);
  const orderIds = (orders ?? []).map((o) => o.id);
  await deleteOrdersByIds(admin, orderIds);
  await admin.from("messages").delete().in("customer_id", ids);
  return { customers: ids.length, orders: orderIds.length };
}

/**
 * Delete PENDING_CONFIRMATION drafts for a buyer phone (and optional empty-item
 * leftovers). Safer than wiping all statuses when a case needs a clean slate
 * before asserting cancel / no payment-link behaviour.
 */
export async function cleanPendingDrafts(admin, businessId, phoneE164) {
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", businessId)
    .eq("phone_e164", phoneE164);
  const ids = (customers ?? []).map((c) => c.id);
  if (!ids.length) return 0;

  const { data: pending } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", businessId)
    .eq("status", "PENDING_CONFIRMATION")
    .in("customer_id", ids);
  return deleteOrdersByIds(
    admin,
    (pending ?? []).map((o) => o.id),
  );
}

const THROWAWAY_CATALOG = [
  {
    name: "Classic Blue Mug",
    description: "Ceramic mug, 350ml. Dishwasher-safe glaze.",
    price_pence: 1200,
    variants: [{ label: "Standard", stock_quantity: 25 }],
  },
  {
    name: "Weekend Sneakers",
    description: "Casual sneakers. Order by UK size.",
    price_pence: 4500,
    variants: [
      { label: "Size 9", stock_quantity: 4 },
      { label: "Size 10", stock_quantity: 6 },
      { label: "Size 11", stock_quantity: 3 },
    ],
  },
  {
    name: "Linen Tote Bag",
    description: "Reusable linen tote for daily errands.",
    price_pence: 1800,
    variants: [
      { label: "Natural", stock_quantity: 12 },
      { label: "Navy", stock_quantity: 8 },
    ],
  },
  {
    name: "Honey Soap Bar",
    description: "Hand-poured honey soap, 100g bar.",
    price_pence: 600,
    variants: [{ label: "100g", stock_quantity: 40 }],
  },
];

/** Insert the tagged verify catalog onto a throwaway shop. Never the pilot. */
export async function seedThrowawayCatalog(admin, businessId) {
  await assertNotPilotBusiness(admin, businessId, "seedThrowawayCatalog");
  for (const item of THROWAWAY_CATALOG) {
    const { data: product, error: productError } = await admin
      .from("products")
      .insert({
        business_id: businessId,
        name: item.name,
        description: `${item.description} ${SEED_TAG}`,
        price_pence: item.price_pence,
        active: true,
      })
      .select("id")
      .single();
    if (productError) throw new Error(productError.message);
    const { error: variantError } = await admin.from("product_variants").insert(
      item.variants.map((variant) => ({
        product_id: product.id,
        business_id: businessId,
        label: variant.label,
        stock_quantity: variant.stock_quantity,
        track_inventory: true,
      })),
    );
    if (variantError) throw new Error(variantError.message);
  }
}

/**
 * Load active seed catalog products (non-deleted products + prefer live variants).
 * Seeds the given throwaway shop when empty. Never writes the pilot.
 */
export async function ensureSeedCatalog(admin, businessId, {
  select = "id, name, price_pence, product_variants(id, label, stock_quantity, reserved_quantity, track_inventory, deleted_at)",
} = {}) {
  await assertNotPilotBusiness(admin, businessId, "ensureSeedCatalog");
  async function load() {
    const { data } = await admin
      .from("products")
      .select(select)
      .eq("business_id", businessId)
      .eq("active", true)
      .is("deleted_at", null)
      .ilike("description", `%${SEED_TAG}%`);
    return data ?? [];
  }

  let products = await load();
  const hasLiveVariant = products.some((p) =>
    (p.product_variants ?? []).some((v) => !v.deleted_at),
  );
  if (products.length && hasLiveVariant) return products;

  console.log("No live seed catalog — seeding throwaway shop…");
  await seedThrowawayCatalog(admin, businessId);
  products = await load();
  if (!products.some((p) => (p.product_variants ?? []).some((v) => !v.deleted_at))) {
    throw new Error("No catalog variant after seed");
  }
  return products;
}

/**
 * Create a tagged throwaway shop with its own WhatsApp receiving number.
 * Optionally copies the pilot Connect account id (read-only).
 */
export async function createMappedThrowawayShop(admin, {
  prefix,
  tag,
  borrowConnect = true,
  extra = {},
} = {}) {
  const slug = `${prefix}-${tag}`.slice(0, 48);
  if (
    slug === PILOT_SLUG ||
    slug.startsWith("herbal") ||
    slug.startsWith("ek-pousser")
  ) {
    throw new Error("refusing pilot slug");
  }
  const email = `${prefix}-${tag}@example.com`;
  const password = `Zz-${tag}!aA1`;
  const receiving = phoneFromRunId(`${prefix}-${tag}`, 8);
  const sellerPhone = phoneFromRunId(`${prefix}-${tag}`, 9);

  let connectId = extra.stripe_connected_account_id ?? null;
  if (borrowConnect && !connectId) {
    const { data: pilot } = await admin
      .from("businesses")
      .select("stripe_connected_account_id, stripe_charges_enabled")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    if (!pilot?.stripe_connected_account_id || !pilot.stripe_charges_enabled) {
      throw new Error("pilot Connect not ready (read-only borrow)");
    }
    connectId = pilot.stripe_connected_account_id;
  }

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
      name: extra.name ?? `ZZ-TEST-${prefix}-${tag}`,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: true,
      stripe_transfers_capability_active: true,
      stripe_connected_account_id: connectId,
      whatsapp_phone_e164: receiving,
      seller_whatsapp_phone_e164: sellerPhone,
      ...extra,
    })
    .select(
      "id, slug, name, owner_user_id, whatsapp_phone_e164, seller_whatsapp_phone_e164, stripe_connected_account_id, stripe_charges_enabled",
    )
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  await assertNotPilotBusiness(admin, business.id, "createMappedThrowawayShop");
  return { userId, email, password, business, receiving, sellerPhone };
}

export function liveVariants(product) {
  return (product?.product_variants ?? []).filter((v) => !v.deleted_at);
}

/** Shared cross-tenant fixture used by settings / storage / images / analytics. */
export const ISOLATION_TENANT_A = {
  email: "tenant-a@tradeflow-test.local",
  password: "TestTenantA!123",
  slug: "tenant-a",
  name: "Tenant A",
};

/**
 * Ensure the isolation tenant user + business exist (create if missing).
 * Callers MUST clean up via deleteIsolationTenantA (or deleteTestBusiness)
 * so leftover guard sees only the pilot (PILOT_SLUG).
 */
export async function ensureIsolationTenantA(admin) {
  const cfg = ISOLATION_TENANT_A;
  let userId = null;
  const { data: listed } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const existing = listed?.users?.find((u) => u.email === cfg.email);
  if (existing) {
    userId = existing.id;
    await admin.auth.admin.updateUserById(userId, { password: cfg.password });
  } else {
    const { data, error } = await admin.auth.admin.createUser({
      email: cfg.email,
      password: cfg.password,
      email_confirm: true,
    });
    if (error) throw error;
    userId = data.user.id;
  }

  let { data: biz } = await admin
    .from("businesses")
    .select("id, slug, name, owner_user_id")
    .eq("slug", cfg.slug)
    .maybeSingle();
  if (!biz) {
    const { data: created, error } = await admin
      .from("businesses")
      .insert({
        owner_user_id: userId,
        slug: cfg.slug,
        name: cfg.name,
      })
      .select("id, slug, name, owner_user_id")
      .single();
    if (error) throw error;
    biz = created;
  } else if (biz.owner_user_id !== userId) {
    await admin
      .from("businesses")
      .update({ owner_user_id: userId, name: cfg.name })
      .eq("id", biz.id);
    biz.owner_user_id = userId;
  }
  return { business: biz, userId };
}

export async function deleteIsolationTenantA(admin) {
  const { data: biz } = await admin
    .from("businesses")
    .select("id, owner_user_id, name")
    .eq("slug", ISOLATION_TENANT_A.slug)
    .maybeSingle();
  if (!biz) {
    const { data: listed } = await admin.auth.admin.listUsers({ perPage: 1000 });
    const u = listed?.users?.find((x) => x.email === ISOLATION_TENANT_A.email);
    if (u) await admin.auth.admin.deleteUser(u.id);
    return;
  }
  await deleteTestBusiness(admin, biz.id, { ownerUserId: biz.owner_user_id });
}

/** Delete a test business created by a verify (never the pilot). */
export async function deleteTestBusiness(admin, businessId, { ownerUserId } = {}) {
  if (!businessId) return;
  const { data: biz } = await admin
    .from("businesses")
    .select("id, name, slug")
    .eq("id", businessId)
    .maybeSingle();
  if (!biz || biz.name === PILOT_NAME || biz.slug === PILOT_SLUG) {
    throw new Error("Refusing to delete pilot / missing business");
  }

  const orderIds = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data: orders } = await admin
      .from("orders")
      .select("id")
      .eq("business_id", businessId)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    const page = orders ?? [];
    for (const row of page) orderIds.push(row.id);
    if (page.length < PAGE) break;
  }
  await deleteOrdersByIds(admin, orderIds);

  for (const table of [
    "ai_knowledge_gaps",
    "ai_describe_usage",
    "analytics_cache",
    "pending_replays",
    "messages",
    "inventory_movements",
    "product_images",
    "product_variants",
    "products",
    "customers",
    "disputes",
    "fraud_warnings",
  ]) {
    const { error } = await admin.from(table).delete().eq("business_id", businessId);
    if (error && !/schema cache|does not exist/i.test(error.message)) {
      console.warn(`deleteTestBusiness ${table}: ${error.message}`);
    }
  }
  await admin.from("businesses").delete().eq("id", businessId);
  if (ownerUserId) {
    await admin.auth.admin.deleteUser(ownerUserId);
  }
}

export { SEED_TAG, PILOT_NAME, PILOT_SLUG, root as VERIFY_ROOT };
