/**
 * Step 55a — one shop's seller cannot read or change another shop's data.
 * Throwaway ZZ-TEST-TENANT-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Report findings; do not fix them.
 *
 *   npx --yes tsx scripts/verify-tenant-isolation.mts
 */
import { spawn, exec } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const execAsync = promisify(exec);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const PORT = new URL(BASE).port || "3000";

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

const admin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-TENANT-${tag}`;

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  shopPhone: string;
  customerId: string;
  customerPhone: string;
  productId: string;
  variantId: string;
  orderId: string;
  orderRef: string;
  threadId: string;
  disputeId: string;
  gapId: string;
  stock: number;
};

type Finding = { check: string; result: "pass" | "fail" | "skipped"; detail: string };

const findings: Finding[] = [];
const results: Array<{ ok: boolean }> = [];
const skipped: string[] = [];

function record(check: string, result: Finding["result"], detail: string) {
  findings.push({ check, result, detail });
  if (result === "pass") {
    results.push({ ok: true });
    console.log(`PASS  ${check} — ${detail}`);
  } else if (result === "fail") {
    results.push({ ok: false });
    console.error(`FAIL  ${check} — ${detail}`);
  } else {
    skipped.push(check);
    console.warn(`SKIP  ${check} — ${detail}`);
  }
}

async function withCap(check: string, fn: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${check} exceeded ${CHECK_MS}ms`)),
          CHECK_MS,
        );
      }),
    ]);
  } catch (err) {
    record(check, "fail", err instanceof Error ? err.message : String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let fakePhoneSeq = 810;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

async function sql<T extends Record<string, unknown>>(query: string): Promise<T[]> {
  const file = resolve(root, `scripts/.tenant-isolation-${tag}.sql`);
  writeFileSync(file, query, "utf8");
  let stdout = "";
  try {
    const ran = await execAsync(
      `npx --yes supabase db query --remote --read-only --output-format json --file "${file}"`,
      {
        cwd: root,
        timeout: CHECK_MS,
        windowsHide: true,
        maxBuffer: 4_000_000,
      },
    );
    stdout = ran.stdout;
    if (ran.stderr && !stdout.includes("{")) {
      throw new Error(ran.stderr.slice(0, 400));
    }
  } finally {
    try {
      unlinkSync(file);
    } catch {
      // Temp SQL is best-effort cleanup.
    }
  }
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error(`information_schema query returned no JSON: ${stdout.slice(0, 200)}`);
  const parsed = JSON.parse(stdout.slice(start)) as { rows?: T[] };
  return parsed.rows ?? [];
}

function anonClient(): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

async function signIn(shop: Shop): Promise<{
  client: SupabaseClient;
  token: string;
  cookie: string;
}> {
  const client = anonClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: shop.email,
    password: shop.password,
  });
  if (error || !data.session) throw error ?? new Error("no session");
  const ref = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split(".")[0];
  const cookie = `sb-${ref}-auth-token=${encodeURIComponent(JSON.stringify(data.session))}`;
  return { client, token: data.session.access_token, cookie };
}

async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await admin.from(table).insert(row).select("*").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data as Record<string, unknown>;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-tenant-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG || slug.startsWith("herbal")) throw new Error("refusing pilot");
  const email = `zz-tenant-${tag}-${suffix}@example.com`;
  const password = `ZzTenant-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const shopPhone = fakePhone();
  const business = await insert("businesses", {
    owner_user_id: created.user.id,
    name: `${NAME}-${suffix}`,
    slug,
    stripe_subscription_status: "active",
    stripe_charges_enabled: false,
    whatsapp_phone_e164: shopPhone,
    seller_whatsapp_phone_e164: fakePhone(),
    delivery_collect_enabled: true,
    delivery_standard_enabled: true,
  });
  const businessId = String(business.id);
  const customerPhone = fakePhone();
  const customer = await insert("customers", {
    business_id: businessId,
    phone_e164: customerPhone,
    name: `${NAME} buyer ${suffix}`,
    preferred_language: "en",
    last_customer_message_at: new Date().toISOString(),
  });
  const product = await insert("products", {
    business_id: businessId,
    name: `${NAME} tea ${suffix}`,
    price_pence: 1200,
    active: true,
  });
  const stock = 7;
  const variant = await insert("product_variants", {
    product_id: product.id,
    business_id: businessId,
    label: "default",
    track_inventory: true,
    stock_quantity: stock,
    reserved_quantity: 0,
  });
  const threadId = randomUUID();
  const orderRef = `TF-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const order = await insert("orders", {
    business_id: businessId,
    customer_id: customer.id,
    thread_id: threadId,
    channel: "whatsapp",
    status: "PAID",
    total_pence: 1200,
    order_ref: orderRef,
    delivery_method: "collect",
    delivery_fee_pence: 0,
  });
  await insert("order_items", {
    order_id: order.id,
    business_id: businessId,
    product_variant_id: variant.id,
    quantity: 1,
    unit_price_pence: 1200,
  });
  await insert("messages", {
    business_id: businessId,
    customer_id: customer.id,
    channel: "whatsapp",
    direction: "inbound",
    normalised_text: `${NAME} hello ${suffix}`,
    thread_id: threadId,
  });
  await insert("order_shipments", {
    order_id: order.id,
    business_id: businessId,
    parcel_index: 0,
    size_class: "small",
    weight_grams: 400,
    carrier: "Royal Mail",
    service: "Tracked 48",
    label_cost_pence: 0,
    tracking_number: `ZZ${tag}${suffix}`.slice(0, 24),
  });
  const dispute = await insert("disputes", {
    business_id: businessId,
    order_id: order.id,
    stripe_dispute_id: `dp_zz_${tag}_${suffix}`,
    stripe_charge_id: `ch_zz_${tag}_${suffix}`,
    amount_pence: 1200,
    currency: "gbp",
    status: "needs_response",
    seller_notes: "original",
  });
  await insert("inventory_movements", {
    business_id: businessId,
    variant_id: variant.id,
    change: stock,
    stock_after: stock,
    reason: "initial",
  });
  const gap = await insert("ai_knowledge_gaps", {
    business_id: businessId,
    product_id: product.id,
    question_text: `${NAME} question ${suffix}`,
    question_hash: `zz-${tag}-${suffix}`,
    status: "open",
  });
  await insert("broadcasts", {
    business_id: businessId,
    message: `${NAME} broadcast ${suffix}`,
  });
  await insert("analytics_cache", {
    business_id: businessId,
    period: "zz-test",
    revenue_pence: 1200,
    order_count: 1,
  });
  await insert("product_images", {
    product_id: product.id,
    business_id: businessId,
    image_url: `https://example.com/${tag}-${suffix}.jpg`,
    sort_order: 0,
  });
  await insert("order_status_history", {
    order_id: order.id,
    business_id: businessId,
    from_status: null,
    to_status: "PAID",
  });
  await insert("order_refunds", {
    order_id: order.id,
    business_id: businessId,
    stripe_refund_id: `re_zz_${tag}_${suffix}`,
    amount_pence: 100,
    status: "succeeded",
    prior_order_status: "PAID",
  });
  await insert("fraud_warnings", {
    business_id: businessId,
    order_id: order.id,
    stripe_efw_id: `issfr_zz_${tag}_${suffix}`,
    stripe_charge_id: `ch_zz_${tag}_${suffix}`,
    status: "open",
  });
  await insert("pending_replays", {
    inbound_message_id: (
      await admin
        .from("messages")
        .select("id")
        .eq("business_id", businessId)
        .limit(1)
        .single()
    ).data!.id,
    business_id: businessId,
    customer_id: customer.id,
    thread_id: threadId,
    status: "pending",
  });
  await insert("deletion_requests", {
    business_id: businessId,
    subject_type: "customer",
    subject_id: customer.id,
    requested_by: "seller",
    status: "pending",
  });
  await insert("ai_describe_usage", {
    business_id: businessId,
    usage_date: "2026-12-29",
    suggestion_count: 1,
  });
  await insert("message_templates", {
    business_id: businessId,
    template_key: `zz_tenant_${tag}_${suffix}`,
    language: "en",
    body: `${NAME} template`,
    variable_names: [],
    category: "utility",
    meta_status: "draft",
  });
  return {
    userId: created.user.id,
    email,
    password,
    businessId,
    slug,
    shopPhone,
    customerId: String(customer.id),
    customerPhone,
    productId: String(product.id),
    variantId: String(variant.id),
    orderId: String(order.id),
    orderRef,
    threadId,
    disputeId: String(dispute.id),
    gapId: String(gap.id),
    stock,
  };
}

const CHILD_TABLES = [
  "pending_replays",
  "inventory_movements",
  "order_shipments",
  "order_items",
  "order_status_history",
  "order_refunds",
  "fraud_warnings",
  "disputes",
  "messages",
  "product_images",
  "product_variants",
  "products",
  "ai_knowledge_gaps",
  "analytics_cache",
  "broadcasts",
  "deletion_requests",
  "ai_describe_usage",
  "message_templates",
  "orders",
  "customers",
];

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  for (const bucket of ["product-images", "business-branding"]) {
    const { data } = await admin.storage.from(bucket).list(shop.businessId);
    const paths = (data ?? []).map((item) => `${shop.businessId}/${item.name}`);
    if (paths.length) await admin.storage.from(bucket).remove(paths);
  }
  for (const table of CHILD_TABLES) {
    await admin.from(table).delete().eq("business_id", shop.businessId);
  }
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function snapshotB(shop: Shop) {
  const counts: Record<string, number> = {};
  for (const table of CHILD_TABLES) {
    const { count } = await admin
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq("business_id", shop.businessId);
    counts[table] = count ?? 0;
  }
  const { data: variant } = await admin
    .from("product_variants")
    .select("stock_quantity")
    .eq("id", shop.variantId)
    .maybeSingle();
  const { data: order } = await admin
    .from("orders")
    .select("status")
    .eq("id", shop.orderId)
    .maybeSingle();
  const { data: dispute } = await admin
    .from("disputes")
    .select("seller_notes, status")
    .eq("id", shop.disputeId)
    .maybeSingle();
  const { data: gap } = await admin
    .from("ai_knowledge_gaps")
    .select("status")
    .eq("id", shop.gapId)
    .maybeSingle();
  const { data: customer } = await admin
    .from("customers")
    .select("id, phone_e164")
    .eq("id", shop.customerId)
    .maybeSingle();
  return {
    counts,
    stock: variant?.stock_quantity ?? null,
    orderStatus: order?.status ?? null,
    disputeNotes: dispute?.seller_notes ?? null,
    disputeStatus: dispute?.status ?? null,
    gapStatus: gap?.status ?? null,
    customerPhone: customer?.phone_e164 ?? null,
  };
}

function cloneForInsert(row: Record<string, unknown>, businessId: string) {
  const next = { ...row, business_id: businessId };
  if ("id" in next) delete next.id;
  for (const key of Object.keys(next)) {
    const value = next[key];
    if (typeof value === "string" && /(^stripe_|_id$|order_ref|question_hash|template_key|tracking_number)/.test(key) && key !== "business_id" && key !== "product_id" && key !== "variant_id" && key !== "order_id" && key !== "customer_id" && key !== "product_variant_id" && key !== "inbound_message_id") {
      next[key] = `${value}-x`.slice(0, 80);
    }
  }
  if (typeof next.order_ref === "string") next.order_ref = `TF-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  if (typeof next.usage_date === "string") next.usage_date = "2026-12-28";
  if (typeof next.period === "string") next.period = `zz-${randomUUID().slice(0, 6)}`;
  return next;
}

async function api(
  token: string,
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text: text.slice(0, 180) };
}

function twilioSignature(url: string, params: Record<string, string>) {
  const token = process.env.TWILIO_AUTH_TOKEN ?? "";
  const sorted = Object.keys(params).sort();
  let data = url;
  for (const key of sorted) data += key + params[key];
  return createHmac("sha1", token).update(Buffer.from(data, "utf8")).digest("base64");
}

async function postWhatsApp(params: Record<string, string>) {
  const url = `${BASE}/api/webhooks/ingress`;
  const body = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Twilio-Signature": twilioSignature(url, params),
      "X-TradeFlow-Verify": "1",
    },
    body,
  });
  return { status: response.status, text: (await response.text()).slice(0, 240) };
}

let server: ReturnType<typeof spawn> | null = null;
let startedServer = false;

async function ensureServer() {
  const up = await fetch(`${BASE}/login`).then((r) => r.ok || r.status === 307, () => false);
  if (up) return;
  server = spawn(
    process.execPath,
    [resolve(root, "node_modules/next/dist/bin/next"), "dev", "-p", PORT],
    {
      cwd: root,
      env: { ...process.env, TWILIO_DRY_RUN: "true", RATE_LIMIT_DISABLED: "true" },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  startedServer = true;
  for (let i = 0; i < 90; i += 1) {
    if (await fetch(`${BASE}/login`).then((r) => r.ok || r.status === 307, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("local server did not start");
}

function stopServer() {
  if (startedServer && server?.pid) {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    } else {
      server.kill("SIGTERM");
    }
  }
}

async function main() {
  const shops: Shop[] = [];
  try {
    const shopA = await createShop("a");
    const shopB = await createShop("b");
    shops.push(shopA, shopB);
    const sessionA = await signIn(shopA);
    await signIn(shopB);

    await withCap("1-discover", async () => {
      const tenant = await sql<{ table_name: string }>(
        "select table_name from information_schema.columns where table_schema = 'public' and column_name = 'business_id' order by table_name",
      );
      const platform = await sql<{ table_name: string }>(
        "select t.table_name from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE' and not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = 'business_id') order by t.table_name",
      );
      record(
        "1-discover",
        tenant.length > 0 ? "pass" : "fail",
        `business_id tables=${tenant.map((r) => r.table_name).join(",")}; platform=${platform.map((r) => r.table_name).join(",")}`,
      );

      const selectFails: string[] = [];
      const anonFails: string[] = [];
      const insertFails: string[] = [];
      const updateFails: string[] = [];
      const deleteFails: string[] = [];
      const anon = anonClient();

      for (const table of tenant.map((r) => r.table_name)) {
        const selected = await sessionA.client
          .from(table)
          .select("*")
          .eq("business_id", shopB.businessId);
        if ((selected.data ?? []).length > 0) {
          selectFails.push(`${table}:${selected.data!.length}`);
        }

        const anonSel = await anon.from(table).select("*").eq("business_id", shopB.businessId);
        if ((anonSel.data ?? []).length > 0) anonFails.push(`${table}:${anonSel.data!.length}`);

        const before = await admin
          .from(table)
          .select("*")
          .eq("business_id", shopB.businessId);
        const beforeCount = (before.data ?? []).length;
        const sample = (before.data ?? [])[0] as Record<string, unknown> | undefined;
        if (sample) {
          const inserted = await sessionA.client
            .from(table)
            .insert(cloneForInsert(sample, shopB.businessId))
            .select("*");
          const afterInsert = await admin
            .from(table)
            .select("*", { count: "exact", head: true })
            .eq("business_id", shopB.businessId);
          if (!inserted.error || (afterInsert.count ?? 0) > beforeCount) {
            insertFails.push(`${table}:${inserted.error?.message ?? "inserted"}`);
            if ((afterInsert.count ?? 0) > beforeCount) {
              insertFails.push(`${table}:row count rose`);
            }
          }
        } else {
          insertFails.push(`${table}:no B row to clone`);
        }

        const updated = await sessionA.client
          .from(table)
          .update({ business_id: shopB.businessId })
          .eq("business_id", shopB.businessId)
          .select("*");
        if ((updated.data ?? []).length > 0) updateFails.push(`${table}:${updated.data!.length}`);

        const deleted = await sessionA.client
          .from(table)
          .delete()
          .eq("business_id", shopB.businessId)
          .select("*");
        const afterDelete = await admin
          .from(table)
          .select("*", { count: "exact", head: true })
          .eq("business_id", shopB.businessId);
        if ((deleted.data ?? []).length > 0 || (afterDelete.count ?? 0) < beforeCount) {
          deleteFails.push(`${table}:deleted=${(deleted.data ?? []).length} left=${afterDelete.count}`);
        }
      }

      record(
        "1-select-seller-A",
        selectFails.length === 0 ? "pass" : "fail",
        selectFails.length ? `FINDING rows visible: ${selectFails.join(", ")}` : "0 rows on every business_id table",
      );
      record(
        "1-select-anon",
        anonFails.length === 0 ? "pass" : "fail",
        anonFails.length ? `FINDING anon rows: ${anonFails.join(", ")}` : "0 rows for anon on every business_id table",
      );
      record(
        "1-insert",
        insertFails.length === 0 ? "pass" : "fail",
        insertFails.length ? `FINDING insert not rejected: ${insertFails.join(", ")}` : "INSERT with B business_id rejected",
      );
      record(
        "1-update",
        updateFails.length === 0 ? "pass" : "fail",
        updateFails.length ? `FINDING update affected rows: ${updateFails.join(", ")}` : "UPDATE of B rows affected 0",
      );
      record(
        "1-delete",
        deleteFails.length === 0 ? "pass" : "fail",
        deleteFails.length ? `FINDING delete affected rows: ${deleteFails.join(", ")}` : "DELETE of B rows affected 0",
      );

      const readableA: string[] = [];
      const readableAnon: string[] = [];
      const leakedB: string[] = [];
      for (const table of platform.map((r) => r.table_name)) {
        const asA = await sessionA.client.from(table).select("*").limit(20);
        const asAnon = await anon.from(table).select("*").limit(20);
        if ((asA.data ?? []).length > 0) readableA.push(`${table}:${asA.data!.length}`);
        if ((asAnon.data ?? []).length > 0) readableAnon.push(`${table}:${asAnon.data!.length}`);
        const rows = [...(asA.data ?? []), ...(asAnon.data ?? [])] as Record<string, unknown>[];
        if (rows.some((row) => row.id === shopB.businessId || row.business_id === shopB.businessId)) {
          leakedB.push(table);
        }
      }
      const platformOk = readableA.length === 0 && readableAnon.length === 0;
      record(
        "1-platform",
        platformOk ? "pass" : "fail",
        platformOk
          ? "no platform table readable by seller A or anon"
          : `FINDING readable sellerA=[${readableA.join(", ") || "none"}] anon=[${readableAnon.join(", ") || "none"}] B-visible=[${leakedB.join(", ") || "none"}]`,
      );
    });

    await withCap("2-rpc", async () => {
      const before = await admin
        .from("product_variants")
        .select("stock_quantity")
        .eq("id", shopB.variantId)
        .single();
      const rpc = await sessionA.client.rpc("adjust_variant_stock", {
        p_variant_id: shopB.variantId,
        p_stock_quantity: 1,
        p_reason: "manual_adjustment",
      });
      const after = await admin
        .from("product_variants")
        .select("stock_quantity")
        .eq("id", shopB.variantId)
        .single();
      const denied = Boolean(rpc.error) && /not_allowed/i.test(rpc.error?.message ?? "");
      const unchanged = after.data?.stock_quantity === before.data?.stock_quantity;
      record(
        "2-adjust-stock",
        denied && unchanged ? "pass" : "fail",
        denied && unchanged
          ? "not_allowed and B stock unchanged"
          : `FINDING error=${rpc.error?.message ?? "none"} stock ${before.data?.stock_quantity}->${after.data?.stock_quantity}`,
      );

      const grants = await sql<{ routine_name: string; anon: boolean; authenticated: boolean }>(
        "select p.proname as routine_name, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) order by p.proname",
      );
      const listed = grants
        .map((g) => {
          const roles = [g.anon ? "anon" : "", g.authenticated ? "authenticated" : ""]
            .filter(Boolean)
            .join("+");
          return `${g.routine_name}:${roles}`;
        })
        .join(", ");
      record("2-function-grants", "pass", listed || "none");
    });

    await withCap("3-api", async () => {
      await ensureServer();
      const before = await snapshotB(shopB);
      const calls: Array<{ name: string; method: string; path: string; body?: unknown }> = [
        { name: "orders/collect", method: "POST", path: `/api/orders/${shopB.orderId}/collect`, body: {} },
        { name: "orders/deliver", method: "POST", path: `/api/orders/${shopB.orderId}/deliver`, body: {} },
        { name: "orders/dispatch", method: "POST", path: `/api/orders/${shopB.orderId}/dispatch`, body: {} },
        { name: "orders/pack", method: "POST", path: `/api/orders/${shopB.orderId}/pack`, body: { parcels: [] } },
        { name: "orders/unpack", method: "POST", path: `/api/orders/${shopB.orderId}/unpack`, body: {} },
        { name: "orders/refund", method: "POST", path: `/api/orders/${shopB.orderId}/refund`, body: {} },
        { name: "orders/labels", method: "POST", path: `/api/orders/${shopB.orderId}/labels`, body: { rateChoices: [{ parcelIndex: 0, rateObjectId: "rate_zz" }] } },
        { name: "orders/parcel-rates", method: "POST", path: `/api/orders/${shopB.orderId}/parcel-rates`, body: {} },
        { name: "orders/shipping-rates", method: "POST", path: `/api/orders/${shopB.orderId}/shipping-rates`, body: {} },
        { name: "orders/ready-for-collection", method: "POST", path: `/api/orders/${shopB.orderId}/ready-for-collection`, body: {} },
        { name: "orders/confirm-collect-time", method: "POST", path: `/api/orders/${shopB.orderId}/confirm-collect-time`, body: { text: "Saturday" } },
        { name: "orders/extend-collect-by", method: "POST", path: `/api/orders/${shopB.orderId}/extend-collect-by`, body: {} },
        { name: "orders/cancel-uncollected", method: "POST", path: `/api/orders/${shopB.orderId}/cancel-uncollected`, body: {} },
        { name: "orders/return-decision", method: "POST", path: `/api/orders/${shopB.orderId}/return-decision`, body: { decision: "decline" } },
        { name: "orders/mark-returned", method: "POST", path: `/api/orders/${shopB.orderId}/mark-returned`, body: { restock: false } },
        { name: "orders/labels/print", method: "GET", path: `/api/orders/labels/print?orderIds=${shopB.orderId}` },
        { name: "customers/erase", method: "POST", path: `/api/dashboard/customers/${shopB.customerId}/erase`, body: {} },
        { name: "disputes/notes", method: "POST", path: `/api/dashboard/disputes/${shopB.disputeId}/notes`, body: { notes: "hijack" } },
        { name: "disputes/accept", method: "POST", path: `/api/dashboard/disputes/${shopB.disputeId}/accept`, body: {} },
        { name: "disputes/submit", method: "POST", path: `/api/dashboard/disputes/${shopB.disputeId}/submit`, body: {} },
        { name: "disputes/message-buyer", method: "POST", path: `/api/dashboard/disputes/${shopB.disputeId}/message-buyer`, body: { mode: "copied", text: "hi" } },
        { name: "knowledge-gaps", method: "PATCH", path: `/api/dashboard/knowledge-gaps/${shopB.gapId}`, body: { action: "dismiss" } },
        { name: "products/describe", method: "POST", path: "/api/dashboard/products/describe", body: { productId: shopB.productId } },
        { name: "inventory-movements", method: "GET", path: `/api/dashboard/inventory-movements?variantId=${shopB.variantId}` },
        { name: "inbox/reply", method: "POST", path: `/api/inbox/${shopB.threadId}/reply`, body: { text: "hello", acknowledgeOutsideWindow: true } },
        { name: "inbox/assist", method: "POST", path: `/api/inbox/${shopB.threadId}/assist`, body: { action: "draft", text: "hello" } },
        { name: "inbox/resume-ai", method: "POST", path: `/api/inbox/${shopB.threadId}/resume-ai`, body: {} },
        { name: "active-business", method: "POST", path: "/api/dashboard/active-business", body: { businessId: shopB.businessId } },
      ];
      const unexpected: string[] = [];
      const untested = [
        "dashboard/products/import: no shop id, own catalog only",
        "dashboard/products/export: no id",
        "dashboard/data-export: no id",
        "dashboard/shop-close: closes the caller's own shop",
        "dashboard/billing-portal: no id",
        "dashboard/delivery-failures/acknowledge: no id",
        "dashboard/active-business GET/DELETE: no foreign id",
        "inbox/preview: no id",
        "orders/pack-all and labels/buy-all: no foreign id",
      ];
      for (const call of calls) {
        const res = await api(sessionA.token, sessionA.cookie, call.method, call.path, call.body);
        const blocked = res.status === 403 || res.status === 404;
        if (!blocked || res.status === 200) {
          unexpected.push(`${call.name}=${res.status} ${res.text}`);
        }
      }
      const after = await snapshotB(shopB);
      const changed = JSON.stringify(before) !== JSON.stringify(after);
      record(
        "3-api",
        unexpected.length === 0 && !changed ? "pass" : "fail",
        `${unexpected.length ? `FINDING non-403/404: ${unexpected.join(", ")}` : "all tested routes 403/404"}; data ${changed ? "FINDING B data changed" : "unchanged"}. Untested: ${untested.join("; ")}`,
      );
    });

    await withCap("4-public", async () => {
      await ensureServer();
      const madeUp = await fetch(`${BASE}/t/TF-DEADBEEF`);
      const real = await fetch(`${BASE}/t/${shopB.orderRef}`);
      const realBody = await real.text();
      const payOk = await fetch(`${BASE}/pay/success?session_id=cs_test_zz_missing`);
      const payCancel = await fetch(`${BASE}/pay/cancelled?order_ref=${shopB.orderRef}`);
      const loadedOther = real.status === 200 && realBody.includes(shopB.orderRef);
      record(
        "4-public",
        madeUp.status === 404 && loadedOther ? "fail" : madeUp.status === 404 ? "pass" : "fail",
        `orderRef is TF- plus 8 hex chars from 4 random bytes (about 32 bits), unique, no buyer token. Made-up /t/TF-DEADBEEF status=${madeUp.status}. B real ref without token status=${real.status} loaded=${loadedOther}. /pay/success looks up stripe_checkout_session_id with the service role and needs no buyer login (missing session status=${payOk.status}). /pay/cancelled accepts order_ref for language only (status=${payCancel.status}). ${loadedOther ? "FINDING one buyer can load another order tracking page by changing the reference." : ""}`,
      );
    });

    await withCap("5-storage", async () => {
      const policies = await sql<{ bucket: string; policyname: string; cmd: string; roles: string }>(
        "select case when qual like '%product-images%' or with_check like '%product-images%' then 'product-images' when qual like '%business-branding%' or with_check like '%business-branding%' then 'business-branding' else 'other' end as bucket, policyname, cmd, array_to_string(roles, ',') as roles from pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname",
      );
      const buckets = await sql<{ id: string; public: boolean }>(
        "select id, public from storage.buckets where id in ('product-images', 'business-branding') order by id",
      );
      const bytes = Buffer.from("zz-tenant-isolation");
      const productPath = `${shopB.businessId}/zz-${tag}.jpg`;
      const logoPath = `${shopB.businessId}/logo-zz-${tag}.jpg`;
      const up1 = await admin.storage.from("product-images").upload(productPath, bytes, {
        contentType: "image/jpeg",
        upsert: true,
      });
      const up2 = await admin.storage.from("business-branding").upload(logoPath, bytes, {
        contentType: "image/jpeg",
        upsert: true,
      });
      if (up1.error || up2.error) throw new Error(up1.error?.message ?? up2.error?.message);
      const over1 = await sessionA.client.storage.from("product-images").upload(productPath, Buffer.from("hijack"), {
        contentType: "image/jpeg",
        upsert: true,
      });
      const del1 = await sessionA.client.storage.from("product-images").remove([productPath]);
      const over2 = await sessionA.client.storage.from("business-branding").upload(logoPath, Buffer.from("hijack"), {
        contentType: "image/jpeg",
        upsert: true,
      });
      const del2 = await sessionA.client.storage.from("business-branding").remove([logoPath]);
      const still1 = await admin.storage.from("product-images").download(productPath);
      const still2 = await admin.storage.from("business-branding").download(logoPath);
      const kept =
        !still1.error &&
        !still2.error &&
        (await still1.data!.text()) === "zz-tenant-isolation" &&
        (await still2.data!.text()) === "zz-tenant-isolation";
      const blocked = Boolean(over1.error) && Boolean(over2.error) && kept;
      record(
        "5-storage",
        blocked ? "pass" : "fail",
        `buckets=${buckets.map((b) => `${b.id}:public=${b.public}`).join(", ")}; policies=${policies.map((p) => `${p.policyname}/${p.cmd}`).join(", ")}; A overwrite product=${over1.error?.message ?? "ok"} delete=${del1.error?.message ?? JSON.stringify(del1.data)}; logo overwrite=${over2.error?.message ?? "ok"} delete=${del2.error?.message ?? JSON.stringify(del2.data)}; B files kept=${kept}${blocked ? "" : " FINDING"}`,
      );
    });

    await withCap("6-webhook", async () => {
      await ensureServer();
      const before = await snapshotB(shopB);
      const stranger = fakePhone();
      const first = await postWhatsApp({
        From: `whatsapp:${stranger}`,
        To: `whatsapp:${shopA.shopPhone}`,
        Body: "hello from isolation check",
        MessageSid: `SMzz${tag}a`,
        ProfileName: "ZZ stranger",
        NumMedia: "0",
      });
      const second = await postWhatsApp({
        From: `whatsapp:${shopB.customerPhone}`,
        To: `whatsapp:${shopA.shopPhone}`,
        Body: "hello from B customer to A",
        MessageSid: `SMzz${tag}b`,
        ProfileName: "ZZ B customer",
        NumMedia: "0",
      });
      const after = await snapshotB(shopB);
      const { data: aStranger } = await admin
        .from("customers")
        .select("id, business_id")
        .eq("business_id", shopA.businessId)
        .eq("phone_e164", stranger)
        .maybeSingle();
      const { data: aFromB } = await admin
        .from("customers")
        .select("id, business_id")
        .eq("business_id", shopA.businessId)
        .eq("phone_e164", shopB.customerPhone)
        .maybeSingle();
      const { data: bStill } = await admin
        .from("customers")
        .select("id")
        .eq("id", shopB.customerId)
        .eq("business_id", shopB.businessId)
        .maybeSingle();
      const bUntouched = JSON.stringify(before.counts) === JSON.stringify(after.counts) && Boolean(bStill);
      const separate = Boolean(aFromB?.id) && aFromB?.id !== shopB.customerId;
      const ok = first.status === 200 && second.status === 200 && Boolean(aStranger) && separate && bUntouched;
      record(
        "6-webhook",
        ok ? "pass" : "fail",
        `A stranger status=${first.status} customer=${aStranger?.id ?? "none"}; B phone to A status=${second.status} A customer=${aFromB?.id ?? "none"} separate=${separate}; B untouched=${bUntouched}${ok ? "" : " FINDING"}`,
      );
    });
  } finally {
    for (const shop of shops) {
      try {
        await deleteShop(shop);
      } catch (err) {
        record("cleanup", "fail", err instanceof Error ? err.message : String(err));
      }
    }
    stopServer();
    const { data: leftoverShops } = await admin
      .from("businesses")
      .select("id, slug")
      .like("slug", `zz-test-tenant-${tag}%`);
    const leftover = leftoverShops ?? [];
    const { data: pilot } = await admin
      .from("businesses")
      .select("id, slug")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    record(
      "cleanup",
      leftover.length === 0 && pilot?.slug === PILOT_SLUG ? "pass" : "fail",
      `leftover=${leftover.length} pilot=${pilot?.slug ?? "MISSING"}`,
    );
  }

  console.log("\nFINDINGS");
  console.log("check | result | detail");
  for (const row of findings) {
    console.log(`${row.check} | ${row.result} | ${row.detail}`);
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  stopServer();
  process.exit(1);
});
