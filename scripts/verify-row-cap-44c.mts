/**
 * Step 44c — remaining fetchAllRows conversions past the 1000-row cap.
 * Throwaway ZZ-TEST-44C-* only. Never touches herbal-tisane-shop.
 * Twilio is stubbed. Fake +4477009xxxxx buyers only.
 *
 *   npx --yes tsx scripts/verify-row-cap-44c.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchThreadMessages, fetchThreadReplays } from "../src/lib/inbox/thread.ts";
import { ORDER_STATUS } from "../src/lib/orders/status.ts";
import { eraseCustomer, findErasureBlocks } from "../src/lib/privacy/erase-customer.ts";
import { buildSellerDataExport } from "../src/lib/privacy/export-seller-data.ts";
import { purgeClosedShop } from "../src/lib/privacy/shop-lifecycle.ts";
import {
  fetchActiveCatalog,
  fetchExistingProductNames,
} from "../src/lib/products/catalog.ts";
import { CSV_TEMPLATE, parseCatalogCsv } from "../src/lib/products/csv-import.ts";
import { fetchPublicStorefront } from "../src/lib/storefront/catalog.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const BULK = 1100;
const CHECK_MS = 120_000;

for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
  const l = line.trim();
  const eq = l.indexOf("=");
  if (!l || l.startsWith("#") || eq < 0) continue;
  process.env[l.slice(0, eq)] ??= l.slice(eq + 1).replace(/^(["'])(.*)\1$/, "$2");
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TWILIO_ACCOUNT_SID = "ACzz44c";
process.env.TWILIO_AUTH_TOKEN = "zz44c";

type Seen = { table: string; method: string; params: URLSearchParams };
let seen: Seen[] = [];
let twilioCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname.endsWith("twilio.com")) {
    twilioCalls += 1;
    return new Response(null, { status: 204 });
  }
  const m = url.pathname.match(/\/rest\/v1\/([a-z_]+)$/);
  if (m) seen.push({ table: m[1]!, method: init?.method ?? "GET", params: url.searchParams });
  return realFetch(input, init);
}) as typeof fetch;

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const slug = `zz-test-44c-${tag}`.slice(0, 48);

const results: Array<{ site: string; ok: boolean }> = [];
const skipped: string[] = [];
function check(site: string, name: string, ok: boolean, detail = "") {
  results.push({ site, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${site} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function withCap(site: string, fn: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
  } catch (err) {
    const e = err as { message?: string };
    check(site, "crashed", false, e?.message ?? String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function insertChunks(table: string, rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += 250) {
    const { error } = await admin.from(table).insert(rows.slice(i, i + 250));
    if (error) throw error;
  }
}

async function count(table: string, businessId: string, filter?: (q: any) => any) {
  let q: any = admin.from(table).select("id", { count: "exact", head: true }).eq("business_id", businessId);
  if (filter) q = filter(q);
  const { count: n, error } = await q;
  if (error) throw error;
  return n as number;
}

const phone = (i: number) => `+4477009${String(i).padStart(5, "0")}`;
const base = Date.parse("2026-01-01T00:00:00Z");
const at = (i: number) => new Date(base + i * 1000).toISOString();

function paged(site: string, table: string, order = "created_at.asc,id.asc") {
  const reads = seen.filter((s) => s.table === table && s.method === "GET" && s.params.has("offset"));
  const offsets = reads.map((r) => Number(r.params.get("offset")));
  check(
    site,
    `${table} paged with stable order`,
    offsets.includes(0) && offsets.includes(1000) && reads.every((r) => r.params.get("order") === order),
    `offsets=${offsets.join(",")} order=${reads[0]?.params.get("order")}`,
  );
}

function chunked(site: string, table: string, column: string) {
  const sizes = seen
    .filter((s) => s.table === table && s.params.get(column)?.startsWith("in.("))
    .map((s) => s.params.get(column)!.slice(4, -1).split(",").length);
  const total = sizes.reduce((a, b) => a + b, 0);
  check(
    site,
    `${table}.${column} .in chunked at 200`,
    sizes.length > 0 && Math.max(...sizes) <= 200 && total >= BULK,
    `calls=${sizes.length} max=${Math.max(0, ...sizes)} ids=${total}`,
  );
}

/** In-memory PostgREST stand-in that caps unpaged reads at 1000 rows. */
function stubClient(tables: Record<string, Record<string, any>[]>) {
  const log: Array<{ table: string; op: string; from: number | null; order: string[] }> = [];
  const from = (table: string) => {
    const filters: Array<(r: Record<string, any>) => boolean> = [];
    const order: string[] = [];
    let op = "select";
    let patch: Record<string, any> = {};
    let range: [number, number] | null = null;
    let single = false;
    let head = false;
    const q: any = {
      select: (_c?: string, o?: { head?: boolean }) => ((head = Boolean(o?.head)), q),
      update: (p: Record<string, any>) => ((op = "update"), (patch = p), q),
      delete: () => ((op = "delete"), q),
      insert: (p: Record<string, any>) => ((op = "insert"), (patch = p), q),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
      not: (k: string, _o: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      order: (k: string) => (order.push(k), q),
      limit: () => q,
      range: (a: number, b: number) => ((range = [a, b]), q),
      maybeSingle: () => ((single = true), q),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
        log.push({ table, op, from: range?.[0] ?? null, order });
        const rows = (tables[table] ??= []);
        let hit = rows.filter((r) => filters.every((f) => f(r)));
        let out: unknown;
        if (op === "insert") {
          const row = { id: randomUUID(), ...patch };
          rows.push(row);
          out = { data: single ? row : [row], error: null };
        } else if (op === "update") {
          for (const r of hit) Object.assign(r, patch);
          out = { data: null, count: hit.length, error: null };
        } else if (op === "delete") {
          tables[table] = rows.filter((r) => !filters.every((f) => f(r)));
          out = { data: null, count: hit.length, error: null };
        } else {
          hit = [...hit].sort((a, b) => {
            for (const k of order) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
            return 0;
          });
          const [a, b] = range ?? [0, 999];
          const page = hit.slice(a, Math.min(b + 1, a + 1000)).map((r) => ({ ...r }));
          out = { data: head ? null : single ? (page[0] ?? null) : page, count: hit.length, error: null };
        }
        return Promise.resolve(out).then(res, rej);
      },
    };
    return q;
  };
  const client = {
    from,
    storage: { from: () => ({ list: async () => ({ data: [] }), remove: async () => ({ data: [] }) }) },
    auth: { admin: { deleteUser: async () => ({ error: null }) } },
  };
  return { client: client as unknown as SupabaseClient, log };
}

async function main() {
  let userId = "";
  let businessId = "";
  try {
    if (slug === PILOT_SLUG || !slug.startsWith("zz-test-44c-")) throw new Error("refusing");
    const { data: user, error: uErr } = await admin.auth.admin.createUser({
      email: `${slug}@example.com`,
      password: `Zz44c-${tag}!aA1`,
      email_confirm: true,
    });
    if (uErr) throw uErr;
    userId = user.user.id;
    const { data: biz, error: bErr } = await admin
      .from("businesses")
      .insert({
        owner_user_id: userId,
        name: `ZZ-TEST-44C-${tag}`,
        slug,
        stripe_subscription_status: "active",
        stripe_charges_enabled: false,
        whatsapp_phone_e164: phone(99999),
        delivery_collect_enabled: true,
        delivery_standard_enabled: true,
      })
      .select("id")
      .single();
    if (bErr) throw bErr;
    businessId = biz.id as string;

    const customerId = randomUUID();
    const threadId = randomUUID();
    const products = Array.from({ length: BULK }, (_, i) => ({
      id: randomUUID(),
      business_id: businessId,
      name: i === BULK - 1 ? "Example Soap Bar" : `Cap Product ${String(i).padStart(4, "0")}`,
      price_pence: 1000,
      active: true,
      created_at: at(i),
    }));
    const messages = Array.from({ length: BULK }, (_, i) => ({
      id: randomUUID(),
      business_id: businessId,
      customer_id: customerId,
      channel: "whatsapp",
      direction: "inbound",
      normalised_text: `zz44c ${i}`,
      raw_payload: { MessageSid: `SMzz44c${i}` },
      thread_id: threadId,
      created_at: at(i),
    }));
    const orders = Array.from({ length: BULK }, (_, i) => ({
      id: randomUUID(),
      business_id: businessId,
      customer_id: customerId,
      thread_id: randomUUID(),
      channel: "whatsapp",
      status: ORDER_STATUS.DELIVERED,
      total_pence: 500,
      notes: "zz44c",
      order_ref: `TF-4C${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: "collect",
      delivery_fee_pence: 0,
      created_at: at(i),
    }));
    const lastOrder = orders[BULK - 1]!;

    await withCap("seed", async () => {
      await insertChunks("products", products);
      await insertChunks(
        "product_variants",
        products.map((p) => ({ business_id: businessId, product_id: p.id, label: "Default", stock_quantity: 0 })),
      );
      await insertChunks(
        "customers",
        Array.from({ length: BULK }, (_, i) => ({
          id: i === 0 ? customerId : randomUUID(),
          business_id: businessId,
          phone_e164: phone(i),
          name: `ZZ-TEST-44C ${i}`,
          created_at: at(i),
        })),
      );
      await insertChunks("messages", messages);
      await insertChunks(
        "pending_replays",
        messages.map((m) => ({
          inbound_message_id: m.id,
          business_id: businessId,
          customer_id: customerId,
          thread_id: threadId,
          status: "succeeded",
        })),
      );
      await insertChunks("orders", orders);
      await insertChunks(
        "order_refunds",
        orders.map((o) => ({
          order_id: o.id,
          business_id: businessId,
          stripe_refund_id: `re_zz44c_${o.id}`,
          amount_pence: 0,
          status: "succeeded",
          reason: "zz44c",
          prior_order_status: ORDER_STATUS.DELIVERED,
        })),
      );
    });
    if (results.some((r) => !r.ok)) return;

    await withCap("1", async () => {
      seen = [];
      const catalog = await fetchActiveCatalog(admin, businessId);
      check("1", "fetchActiveCatalog returns 1100", catalog.length === BULK, `got ${catalog.length}`);
      check("1", "last product present", catalog[BULK - 1]?.id === products[BULK - 1]!.id);
      paged("1", "products");
    });

    await withCap("2", async () => {
      seen = [];
      const shop = await fetchPublicStorefront(slug);
      const names = shop?.products.map((p) => p.name) ?? [];
      check("2", "fetchPublicStorefront returns 1100", names.length === BULK, `got ${names.length}`);
      check("2", "still alphabetical", names.every((n, i) => i === 0 || names[i - 1]! <= n));
      paged("2", "products", "name.asc,created_at.asc,id.asc");
    });

    await withCap("3", async () => {
      seen = [];
      const { names, error } = await fetchExistingProductNames(admin, businessId);
      check("3", "existing names returns 1100", !error && names.length === BULK, `got ${names.length}`);
      const parsed = parseCatalogCsv(CSV_TEMPLATE, { existingNames: names, defaultLowStockThreshold: 5 });
      check("3", "duplicate beyond row 1000 detected", parsed.errors.some((e) => /exist|duplicate|already/i.test(e.message)));
      paged("3", "products");
      const route = readFileSync(resolve(root, "src/app/api/dashboard/products/import/route.ts"), "utf8");
      check("3", "import route uses loader", route.includes("fetchExistingProductNames(auth.supabase, business.id)"));
    });

    await withCap("4", async () => {
      seen = [];
      const { rows, error } = await fetchThreadMessages(admin, businessId, threadId);
      check("4", "thread messages returns 1100", !error && rows.length === BULK, `got ${rows.length}`);
      check("4", "oldest first", rows[0]?.id === messages[0]!.id && rows[BULK - 1]?.id === messages[BULK - 1]!.id);
      paged("4", "messages");
      const replays = await fetchThreadReplays(admin, rows.map((r) => r.id as string));
      check("4", "pending_replays returns 1100", replays.length === BULK, `got ${replays.length}`);
      chunked("4", "pending_replays", "inbound_message_id");
      const replayReads = seen.filter((s) => s.table === "pending_replays");
      check("4", "pending_replays stable order", replayReads.every((s) => s.params.get("order") === "created_at.asc,id.asc"));
      const page = readFileSync(resolve(root, "src/app/dashboard/inbox/[threadId]/page.tsx"), "utf8");
      check("4", "thread page uses loaders", page.includes("fetchThreadMessages(") && page.includes("fetchThreadReplays("));
    });

    await withCap("5", async () => {
      seen = [];
      const exp = await buildSellerDataExport(admin, businessId);
      check("5", "export messages counts 1100", exp.counts.messages === BULK, `got ${exp.counts.messages}`);
      const txt = exp.files.find((f) => f.name === "messages.txt")?.content ?? "";
      check("5", "last message exported", txt.includes(`zz44c ${BULK - 1}`));
      paged("5", "messages");
    });

    await withCap("6", async () => {
      await admin.from("orders").update({ status: ORDER_STATUS.PAID }).eq("id", lastOrder.id);
      const blocked = await findErasureBlocks(admin, businessId, customerId);
      check("6", "blocking order beyond 1000 found", blocked.blocked && blocked.orderRefs.includes(lastOrder.order_ref));
      await admin.from("orders").update({ status: ORDER_STATUS.DELIVERED }).eq("id", lastOrder.id);

      await admin.from("order_refunds").update({ status: "pending" }).eq("order_id", lastOrder.id);
      const refundBlock = await findErasureBlocks(admin, businessId, customerId);
      check("6", "pending refund beyond 1000 found", refundBlock.blocked && refundBlock.orderRefs.includes(lastOrder.order_ref));
      await admin.from("order_refunds").update({ status: "succeeded" }).eq("order_id", lastOrder.id);

      seen = [];
      twilioCalls = 0;
      const res = await eraseCustomer(admin, { businessId, customerId, requestedBy: "operator" });
      check("6", "erase succeeded", res.ok, res.ok ? "" : JSON.stringify(res));
      if (!res.ok) return;
      paged("6", "messages");
      paged("6", "orders");
      chunked("6", "order_refunds", "order_id");
      chunked("6", "disputes", "order_id");
      check("6", "all 1100 messages redacted", twilioCalls === BULK, `got ${twilioCalls}`);
      check("6", "all 1100 refund reasons cleared", res.counts.refundReasonsCleared === BULK, `got ${res.counts.refundReasonsCleared}`);
      const left = {
        messages: await count("messages", businessId),
        replays: await count("pending_replays", businessId),
        refunds: await count("order_refunds", businessId, (q) => q.not("reason", "is", null)),
        orders: await count("orders", businessId, (q) => q.is("anonymised_at", null)),
      };
      check("6", "nothing left behind", Object.values(left).every((n) => n === 0), JSON.stringify(left));
    });

    await withCap("7", async () => {
      const past = new Date(Date.now() - 86_400_000).toISOString();
      const { error } = await admin.from("businesses").update({ closed_at: past, purge_after: past }).eq("id", businessId).eq("slug", slug);
      if (error) throw error;
      seen = [];
      const dry = await purgeClosedShop(admin, { businessId, dryRun: true });
      check("7", "dry run counts 1100 customers", dry.ok && dry.counts.customersErased === BULK, JSON.stringify(dry.ok ? dry.counts.customersErased : dry));
      paged("7", "customers");
      await admin.from("businesses").update({ closed_at: null, purge_after: null }).eq("id", businessId).eq("slug", slug);

      const bid = randomUUID();
      const customers = Array.from({ length: BULK }, (_, i) => ({
        id: randomUUID(),
        business_id: bid,
        name: `ZZ-TEST-44C ${i}`,
        phone_e164: phone(i),
        created_at: at(i),
        deleted_at: null as string | null,
      }));
      const stub = stubClient({
        businesses: [{ id: bid, owner_user_id: randomUUID(), slug: "zz-test-44c-stub", closed_at: past, purge_after: past, deleted_at: null }],
        customers,
      });
      const res = await purgeClosedShop(stub.client, { businessId: bid });
      check("7", "stub purge succeeded", res.ok && res.counts.customersErased === BULK, res.ok ? "" : res.error);
      const pages = stub.log.filter((l) => l.table === "customers" && l.from !== null);
      const firstWrite = stub.log.findIndex((l) => l.op !== "select");
      check(
        "7",
        "all customer pages loaded before any write",
        pages.map((p) => p.from).join(",") === "0,1000" &&
          pages.every((p) => p.order.join(",") === "created_at,id" && stub.log.indexOf(p) < firstWrite),
      );
      const remaining = customers.filter((c) => c.name !== "Deleted customer" || !c.deleted_at).length;
      check("7", "no customer left behind", remaining === 0, `remaining=${remaining}`);
    });
  } catch (err) {
    check("setup", "crashed", false, (err as Error)?.message ?? String(err));
  } finally {
    if (businessId) {
      for (const table of [
        "order_refunds",
        "order_items",
        "order_status_history",
        "orders",
        "pending_replays",
        "messages",
        "customers",
        "inventory_movements",
        "product_images",
        "product_variants",
        "products",
        "deletion_requests",
      ]) {
        const { error } = await admin.from(table).delete().eq("business_id", businessId);
        if (error) console.error(`cleanup ${table}: ${error.message}`);
      }
      const { error } = await admin.from("businesses").delete().eq("id", businessId).eq("slug", slug);
      if (error) check("cleanup", "delete shop", false, error.message);
    }
    if (userId) await admin.auth.admin.deleteUser(userId);
    const { data: leftover } = await admin.from("businesses").select("id").eq("slug", slug);
    check("cleanup", "throwaway shop removed", (leftover ?? []).length === 0);

    console.log("");
    for (const site of [...new Set(results.map((r) => r.site))]) {
      const rows = results.filter((r) => r.site === site);
      const passed = rows.filter((r) => r.ok).length;
      console.log(`SITE ${site}: passed=${passed} failed=${rows.length - passed} skipped=${skipped.filter((s) => s === site).length}`);
    }
    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`);
    if (failed || skipped.length) process.exit(1);
  }
}

await main();
