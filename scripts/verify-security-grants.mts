/**
 * Step 35b — anon table grants revoked; seller sessions unchanged.
 * Throwaway ZZ-TEST-SECGR-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only.
 * Code checks always. DB checks skip until
 * 20261220320000_security_grants.sql is applied.
 * Grants themselves are verified in the SQL editor (information_schema
 * is not exposed through the API).
 *
 *   npx --yes tsx scripts/verify-security-grants.mts
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const MIGRATION = resolve(
  root,
  "supabase/migrations/20261220320000_security_grants.sql",
);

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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-SECGR-${tag}`;
const started = Date.now();
const UK_DISPATCH = {
  dispatch_address_line1: "27 Old Gloucester Street",
  dispatch_city: "London",
  dispatch_postcode: "WC1N 3AX",
};

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];
const skipped: string[] = [];

type HeartbeatRow = Record<string, unknown>;

async function snapshotHeartbeats(): Promise<HeartbeatRow[]> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .order("job_name");
  if (error) throw error;
  return (data ?? []) as HeartbeatRow[];
}

function heartbeatsMatch(before: HeartbeatRow[], after: HeartbeatRow[]): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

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

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

function rel(path: string): string {
  return path.replace(root + "\\", "").replace(root + "/", "").replace(/\\/g, "/");
}

/** Tables the unauthenticated anon role reads or writes in src/. */
function anonTouchedTables(): string[] {
  const tables = new Set<string>();
  const sessionImport =
    /from ["']@\/lib\/supabase\/(client|server|middleware)["']/;
  const authenticatedPath =
    /(^|\/)(dashboard|onboarding|api\/dashboard|api\/onboarding|api\/orders|api\/inbox)\//;

  for (const file of walk(resolve(root, "src"))) {
    const text = readFileSync(file, "utf8");
    if (!sessionImport.test(text) && !/NEXT_PUBLIC_SUPABASE_ANON_KEY/.test(text)) {
      continue;
    }
    const path = rel(file);
    if (authenticatedPath.test(path)) continue;
    if (
      path === "src/lib/supabase/client.ts" ||
      path === "src/lib/supabase/server.ts" ||
      path === "src/lib/supabase/middleware.ts" ||
      path === "src/lib/api/auth.ts" ||
      path === "src/middleware.ts" ||
      path === "src/app/page.tsx" ||
      path === "src/app/login/login-form.tsx" ||
      path === "src/app/auth/callback/page.tsx" ||
      path === "src/lib/storage/upload.ts" ||
      path === "src/lib/auth/redirect.ts" ||
      path === "src/lib/auth/active-business.ts"
    ) {
      continue;
    }
    const re = /\.from\(["']([a-z_]+)["']\)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) tables.add(match[1]!);
  }
  return [...tables].sort();
}

function migrationAnonSelectTables(): string[] {
  const sql = readFileSync(MIGRATION, "utf8");
  const tables = new Set<string>();
  const re =
    /GRANT\s+SELECT(?:\s*,\s*[A-Z]+)*\s+ON\s+(?:TABLE\s+)?(?:public\.)?([a-z_]+)\s+TO\s+anon/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(sql))) tables.add(match[1]!);
  return [...tables].sort();
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-secgr-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-secgr-${tag}-${suffix}@example.com`;
  const password = `ZzSecGr-${tag}!aA1`;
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
      seller_whatsapp_phone_e164: fakePhone(),
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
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
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("disputes").delete().in("order_id", orderIds);
    await admin.from("order_refunds").delete().in("order_id", orderIds);
    await admin.from("order_shipments").delete().in("order_id", orderIds);
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  await admin.from("pending_replays").delete().eq("business_id", shop.businessId);
  await admin.from("deletion_requests").delete().eq("business_id", shop.businessId);
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  const { data: products } = await admin
    .from("products")
    .select("id")
    .eq("business_id", shop.businessId);
  const productIds = (products ?? []).map((p) => p.id as string);
  if (productIds.length) {
    await admin.from("product_images").delete().in("product_id", productIds);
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

function anonClient(): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

function blocked(error: { message: string } | null, rows: unknown[] | null) {
  return Boolean(error) || (rows ?? []).length === 0;
}

const ANON_TABLES = [
  "orders",
  "customers",
  "messages",
  "businesses",
  "order_items",
  "order_refunds",
  "disputes",
] as const;

const DB_CHECKS = [
  ...ANON_TABLES.map(
    (table) => `anon cannot SELECT/INSERT/UPDATE/DELETE ${table}`,
  ),
  "anon cannot read product_images",
  "seller can read and write own orders, products, customers, messages, businesses",
  "seller cannot read another shop's rows",
  "anon deletion_requests_select returns nothing",
  "anon pending_replays_select returns nothing",
  "anon pending_replays_delete returns nothing",
  "anon product_images_select_public returns nothing",
];

async function main() {
  let exitCode = 0;
  const shops: Shop[] = [];
  const heartbeatsBefore = await snapshotHeartbeats();

  try {
    const touched = anonTouchedTables();
    const granted = migrationAnonSelectTables();
    check(
      "anon-touched tables in src/ match migration anon SELECT grants",
      JSON.stringify(touched) === JSON.stringify(granted),
      JSON.stringify({ touched, granted }),
    );
    check(
      "migration revokes anon table access and extra authenticated privileges",
      /REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon/.test(
        readFileSync(MIGRATION, "utf8"),
      ) &&
        /REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM authenticated/.test(
          readFileSync(MIGRATION, "utf8"),
        ) &&
        /REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon/.test(
          readFileSync(MIGRATION, "utf8"),
        ),
      granted.join(",") || "anon SELECT grants: none",
    );

    const anon = anonClient();
    const probe = await anon.from("orders").select("id").limit(1);
    const applied = Boolean(probe.error);

    if (!applied) {
      for (const name of DB_CHECKS) skip(name);
    } else {
      const shopA = await createShop("a");
      const shopB = await createShop("b");
      shops.push(shopA, shopB);
      const sellerA = await signIn(shopA);
      const sellerB = await signIn(shopB);

      const { data: customerA, error: cErr } = await admin
        .from("customers")
        .insert({
          business_id: shopA.businessId,
          phone_e164: fakePhone(),
          name: `ZZ-TEST-SECGR ${tag}`,
          preferred_language: "en",
          last_customer_message_at: new Date().toISOString(),
        })
        .select("id")
        .single();
      if (cErr) throw cErr;

      const { data: productA, error: pErr } = await admin
        .from("products")
        .insert({
          business_id: shopA.businessId,
          name: `ZZ SecGr Tea ${tag}`,
          price_pence: 1500,
          active: true,
          size_class: "small",
        })
        .select("id")
        .single();
      if (pErr) throw pErr;
      const { data: variantA, error: vErr } = await admin
        .from("product_variants")
        .insert({
          product_id: productA.id,
          business_id: shopA.businessId,
          label: "default",
          track_inventory: false,
          stock_quantity: 0,
          reserved_quantity: 0,
          weight_grams: 500,
        })
        .select("id")
        .single();
      if (vErr) throw vErr;
      const { error: imgErr } = await admin.from("product_images").insert({
        product_id: productA.id,
        business_id: shopA.businessId,
        image_url: "https://example.com/zz-secgr.png",
        sort_order: 0,
      });
      if (imgErr) throw imgErr;

      const { data: orderA, error: oErr } = await admin
        .from("orders")
        .insert({
          business_id: shopA.businessId,
          customer_id: customerA.id,
          order_ref: `TF-SG${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
          status: "PAID",
          total_pence: 1500,
          channel: "storefront",
        })
        .select("id")
        .single();
      if (oErr) throw oErr;
      const { error: itemErr } = await admin.from("order_items").insert({
        order_id: orderA.id,
        business_id: shopA.businessId,
        product_variant_id: variantA.id,
        quantity: 1,
        unit_price_pence: 1500,
      });
      if (itemErr) throw itemErr;
      const { data: messageA, error: mErr } = await admin
        .from("messages")
        .insert({
          business_id: shopA.businessId,
          customer_id: customerA.id,
          channel: "whatsapp",
          direction: "inbound",
          normalised_text: `zz-secgr ${tag}`,
          thread_id: randomUUID(),
        })
        .select("id")
        .single();
      if (mErr) throw mErr;
      const { error: refundErr } = await admin.from("order_refunds").insert({
        order_id: orderA.id,
        business_id: shopA.businessId,
        stripe_refund_id: `re_zz_secgr_${tag}`,
        amount_pence: 100,
        status: "succeeded",
        prior_order_status: "PAID",
      });
      if (refundErr) throw refundErr;
      const { error: disputeErr } = await admin.from("disputes").insert({
        business_id: shopA.businessId,
        order_id: orderA.id,
        stripe_dispute_id: `dp_zz_secgr_${tag}`,
        stripe_charge_id: `ch_zz_secgr_${tag}`,
        amount_pence: 1500,
        status: "needs_response",
      });
      if (disputeErr) throw disputeErr;
      const { error: delErr } = await admin.from("deletion_requests").insert({
        business_id: shopA.businessId,
        subject_type: "customer",
        subject_id: customerA.id,
        requested_by: "seller",
        status: "completed",
      });
      if (delErr) throw delErr;
      const { error: replayErr } = await admin.from("pending_replays").insert({
        inbound_message_id: messageA.id,
        business_id: shopA.businessId,
        customer_id: customerA.id,
        thread_id: randomUUID(),
        status: "pending",
      });
      if (replayErr) throw replayErr;

      const { data: productB, error: pBErr } = await admin
        .from("products")
        .insert({
          business_id: shopB.businessId,
          name: `ZZ SecGr Other ${tag}`,
          price_pence: 1200,
          active: true,
          size_class: "small",
        })
        .select("id")
        .single();
      if (pBErr) throw pBErr;

      for (const table of ANON_TABLES) {
        const sel = await anon.from(table).select("id").limit(5);
        const ins = await anon.from(table).insert({}).select("id");
        const upd = await anon.from(table).update({}).eq("id", randomUUID()).select("id");
        const del = await anon.from(table).delete().eq("id", randomUUID()).select("id");
        check(
          `anon cannot SELECT/INSERT/UPDATE/DELETE ${table}`,
          blocked(sel.error, sel.data) &&
            Boolean(ins.error) &&
            blocked(upd.error, upd.data) &&
            blocked(del.error, del.data),
          JSON.stringify({
            select: sel.error?.message ?? sel.data,
            insert: ins.error?.message ?? ins.data,
            update: upd.error?.message ?? upd.data,
            delete: del.error?.message ?? del.data,
          }),
        );
      }

      const anonImages = await anon.from("product_images").select("id").limit(5);
      check(
        "anon cannot read product_images",
        blocked(anonImages.error, anonImages.data),
        anonImages.error?.message ?? JSON.stringify(anonImages.data),
      );

      const ownOrders = await sellerA.from("orders").select("id").eq("id", orderA.id);
      const ownProducts = await sellerA
        .from("products")
        .select("id")
        .eq("id", productA.id);
      const ownCustomers = await sellerA
        .from("customers")
        .select("id")
        .eq("id", customerA.id);
      const ownMessages = await sellerA
        .from("messages")
        .select("id")
        .eq("id", messageA.id);
      const ownBiz = await sellerA
        .from("businesses")
        .select("id, name")
        .eq("id", shopA.businessId)
        .maybeSingle();
      const writeBiz = await sellerA
        .from("businesses")
        .update({ name: `${NAME}-a-edited` })
        .eq("id", shopA.businessId)
        .select("id, name")
        .maybeSingle();
      const writeProduct = await sellerA
        .from("products")
        .update({ name: `ZZ SecGr Tea edited ${tag}` })
        .eq("id", productA.id)
        .select("id, name")
        .maybeSingle();
      const writeCustomer = await sellerA
        .from("customers")
        .update({ notes: "zz-secgr" })
        .eq("id", customerA.id)
        .select("id, notes")
        .maybeSingle();
      const writeMessage = await sellerA
        .from("messages")
        .insert({
          business_id: shopA.businessId,
          customer_id: customerA.id,
          channel: "whatsapp",
          direction: "outbound",
          normalised_text: `zz-secgr seller ${tag}`,
          thread_id: randomUUID(),
        })
        .select("id")
        .maybeSingle();
      const writeOrder = await sellerA
        .from("orders")
        .update({ notes: "zz-secgr" })
        .eq("id", orderA.id)
        .select("id, notes")
        .maybeSingle();
      check(
        "seller can read and write own orders, products, customers, messages, businesses",
        (ownOrders.data ?? []).length === 1 &&
          (ownProducts.data ?? []).length === 1 &&
          (ownCustomers.data ?? []).length === 1 &&
          (ownMessages.data ?? []).length === 1 &&
          ownBiz.data?.id === shopA.businessId &&
          writeBiz.data?.name === `${NAME}-a-edited` &&
          writeProduct.data?.name === `ZZ SecGr Tea edited ${tag}` &&
          writeCustomer.data?.notes === "zz-secgr" &&
          Boolean(writeMessage.data?.id) &&
          writeOrder.data?.notes === "zz-secgr",
        JSON.stringify({
          reads: {
            orders: ownOrders.data,
            products: ownProducts.data,
            customers: ownCustomers.data,
            messages: ownMessages.data,
            biz: ownBiz.data,
          },
          writes: {
            biz: writeBiz.error?.message ?? writeBiz.data,
            product: writeProduct.error?.message ?? writeProduct.data,
            customer: writeCustomer.error?.message ?? writeCustomer.data,
            message: writeMessage.error?.message ?? writeMessage.data,
            order: writeOrder.error?.message ?? writeOrder.data,
          },
        }),
      );

      const otherBiz = await sellerA
        .from("businesses")
        .select("id")
        .eq("id", shopB.businessId);
      const otherProduct = await sellerA
        .from("products")
        .select("id")
        .eq("id", productB.id);
      const otherFromB = await sellerB
        .from("orders")
        .select("id")
        .eq("id", orderA.id);
      check(
        "seller cannot read another shop's rows",
        (otherBiz.data ?? []).length === 0 &&
          (otherProduct.data ?? []).length === 0 &&
          (otherFromB.data ?? []).length === 0,
        JSON.stringify({
          otherBiz: otherBiz.data,
          otherProduct: otherProduct.data,
          otherOrder: otherFromB.data,
        }),
      );

      const anonDel = await anon.from("deletion_requests").select("id").limit(5);
      check(
        "anon deletion_requests_select returns nothing",
        blocked(anonDel.error, anonDel.data),
        anonDel.error?.message ?? JSON.stringify(anonDel.data),
      );
      const anonReplaySel = await anon.from("pending_replays").select("id").limit(5);
      check(
        "anon pending_replays_select returns nothing",
        blocked(anonReplaySel.error, anonReplaySel.data),
        anonReplaySel.error?.message ?? JSON.stringify(anonReplaySel.data),
      );
      const anonReplayDel = await anon
        .from("pending_replays")
        .delete()
        .eq("business_id", shopA.businessId)
        .select("id");
      const replayStill = await admin
        .from("pending_replays")
        .select("id")
        .eq("business_id", shopA.businessId);
      check(
        "anon pending_replays_delete returns nothing",
        blocked(anonReplayDel.error, anonReplayDel.data) &&
          (replayStill.data ?? []).length === 1,
        JSON.stringify({
          error: anonReplayDel.error?.message ?? null,
          deleted: anonReplayDel.data,
          remaining: replayStill.data,
        }),
      );
      const anonPublicImages = await anon
        .from("product_images")
        .select("id")
        .eq("product_id", productA.id);
      check(
        "anon product_images_select_public returns nothing",
        blocked(anonPublicImages.error, anonPublicImages.data),
        anonPublicImages.error?.message ?? JSON.stringify(anonPublicImages.data),
      );
    }
  } catch (err) {
    console.error("verify-security-grants crashed:", err);
    exitCode = 1;
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  const heartbeatsAfter = await snapshotHeartbeats().catch(() => null);
  check(
    "cron_heartbeats rows left unchanged",
    Boolean(heartbeatsAfter) &&
      heartbeatsMatch(heartbeatsBefore, heartbeatsAfter ?? []),
    heartbeatsAfter
      ? heartbeatsMatch(heartbeatsBefore, heartbeatsAfter)
        ? "matched"
        : "changed"
      : "could not re-read heartbeats",
  );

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
