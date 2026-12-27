/**
 * order_parse thread context: keep only the current conversation.
 * Throwaway ZZ-TEST-PARSECTX-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 * Helper checks need no AI. Real-AI cases: at most 4 parse calls.
 *
 *   npx --yes tsx scripts/verify-order-parse-context.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  fetchThreadContext,
  parseOrder,
  trimThreadToCurrentConversation,
  type ThreadMessage,
} from "../src/lib/ai/tasks/order-parse.ts";
import { ORDER_STATUS } from "../src/lib/orders/status.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const SUITE_MS = 5 * 60_000;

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
const NAME = `ZZ-TEST-PARSECTX-${tag}`;
const suiteStarted = Date.now();

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  whatsapp: string;
};

type Product = {
  productId: string;
  variantId: string;
  name: string;
  pricePence: number;
};

const results: Array<{
  caseId: string;
  ok: boolean;
  name: string;
  detail: string;
}> = [];
const skipped: Array<{ caseId: string; name: string; reason: string }> = [];
let aiCalls = 0;

function pass(caseId: string, name: string, detail = "") {
  results.push({ caseId, ok: true, name, detail });
  console.log(`PASS  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(caseId: string, name: string, detail = "") {
  results.push({ caseId, ok: false, name, detail });
  console.error(`FAIL  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(caseId: string, name: string, reason: string) {
  skipped.push({ caseId, name, reason });
  console.warn(`SKIP  ${caseId} ${name} — ${reason}`);
}
function check(caseId: string, name: string, ok: boolean, detail = "") {
  if (ok) pass(caseId, name, detail);
  else fail(caseId, name, detail);
}

function remainingSuiteMs(): number {
  return SUITE_MS - (Date.now() - suiteStarted);
}

async function withCap<T>(caseId: string, name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const left = remainingSuiteMs();
  if (left <= 0) {
    skip(caseId, name, "suite exceeded 5 minutes");
    return undefined;
  }
  const ms = Math.min(CHECK_MS, left);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${name} exceeded ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("exceeded")) {
      fail(caseId, name, message);
      if (remainingSuiteMs() <= 0 || Date.now() - suiteStarted >= SUITE_MS) {
        throw new Error("suite exceeded 5 minutes");
      }
      return undefined;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let fakePhoneSeq = 800;
function fakePhone(): string {
  fakePhoneSeq += 1;
  const n = fakePhoneSeq % 1000;
  return `+447700900${String(n).padStart(3, "0")}`;
}

function isoFrom(ms: number): string {
  return new Date(ms).toISOString();
}

function msg(
  direction: "inbound" | "outbound",
  text: string,
  createdAt: string,
): ThreadMessage {
  return { direction, normalised_text: text, created_at: createdAt };
}

function texts(rows: ThreadMessage[]): string[] {
  return rows.map((row) => row.normalised_text ?? "");
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-parsectx-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-parsectx-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzParse-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const whatsapp = fakePhone();
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: false,
      whatsapp_phone_e164: whatsapp,
      delivery_collect_enabled: true,
      delivery_standard_enabled: false,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    businessId: business.id as string,
    slug: business.slug as string,
    whatsapp,
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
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
  const { error: bizErr } = await admin
    .from("businesses")
    .delete()
    .eq("id", shop.businessId);
  if (bizErr) throw bizErr;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createCustomer(businessId: string) {
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: `ZZ-TEST-PARSECTX ${tag}`,
      preferred_language: "en",
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return { id: data.id as string, phone: data.phone_e164 as string };
}

async function createProduct(
  businessId: string,
  name: string,
  pricePence: number,
): Promise<Product> {
  const { data: product, error } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name,
      price_pence: pricePence,
      active: true,
    })
    .select("id, name, price_pence")
    .single();
  if (error) throw error;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      business_id: businessId,
      product_id: product.id,
      label: "Default",
      stock_quantity: 50,
      reserved_quantity: 0,
      track_inventory: true,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return {
    productId: product.id as string,
    variantId: variant.id as string,
    name: product.name as string,
    pricePence: product.price_pence as number,
  };
}

async function insertMessage(params: {
  shop: Shop;
  customerId: string;
  threadId: string;
  direction: "inbound" | "outbound";
  text: string;
  createdAt: string;
}) {
  const { error } = await admin.from("messages").insert({
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    channel: "whatsapp",
    direction: params.direction,
    normalised_text: params.text,
    thread_id: params.threadId,
    created_at: params.createdAt,
    raw_payload: { provider: "twilio", dry_run: true },
  });
  if (error) throw error;
}

async function insertOrder(params: {
  shop: Shop;
  customerId: string;
  threadId: string;
  status: string;
  createdAt: string;
  product: Product;
  quantity: number;
}) {
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: params.shop.businessId,
      customer_id: params.customerId,
      thread_id: params.threadId,
      channel: "whatsapp",
      status: params.status,
      total_pence: params.product.pricePence * params.quantity,
      order_ref: `TF-PC${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: "collect",
      created_at: params.createdAt,
      updated_at: params.createdAt,
    })
    .select("id")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: params.shop.businessId,
    product_variant_id: params.product.variantId,
    quantity: params.quantity,
    unit_price_pence: params.product.pricePence,
  });
  if (itemErr) throw itemErr;
  const { error: histErr } = await admin.from("order_status_history").insert({
    order_id: order.id,
    business_id: params.shop.businessId,
    from_status:
      params.status === ORDER_STATUS.PENDING_CONFIRMATION
        ? null
        : ORDER_STATUS.PENDING_CONFIRMATION,
    to_status: params.status,
    changed_at: params.createdAt,
  });
  if (histErr) throw histErr;
  return order.id as string;
}

function failingBoundaryClient(messages: ThreadMessage[]): SupabaseClient {
  const chain = (result: { data: unknown; error: { message: string } | null }) => {
    const api: Record<string, unknown> = {};
    const self = () => api;
    api.select = self;
    api.eq = self;
    api.is = self;
    api.in = self;
    api.order = self;
    api.limit = self;
    api.maybeSingle = async () => result;
    api.then = (
      resolve: (value: unknown) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise.resolve(result).then(resolve, reject);
    return api;
  };

  return {
    from(table: string) {
      if (table === "messages") {
        return chain({ data: [...messages].reverse(), error: null });
      }
      return chain({
        data: null,
        error: { message: "simulated boundary failure" },
      });
    },
  } as unknown as SupabaseClient;
}

function itemMatches(item: { matched_product_id: string | null; product_query: string }, product: Product) {
  if (item.matched_product_id === product.productId) return true;
  return item.product_query.toLowerCase().includes(product.name.toLowerCase());
}

async function main() {
  let shop: Shop | null = null;
  try {
    const t0 = Date.now();
    const gapMessages: ThreadMessage[] = [
      msg("inbound", "old-1", isoFrom(t0 - 4 * 60 * 60 * 1000)),
      msg("outbound", "old-2", isoFrom(t0 - 4 * 60 * 60 * 1000 + 10 * 60 * 1000)),
      msg("inbound", "old-3", isoFrom(t0 - 4 * 60 * 60 * 1000 + 20 * 60 * 1000)),
      msg("outbound", "old-4", isoFrom(t0 - 4 * 60 * 60 * 1000 + 30 * 60 * 1000)),
      msg("inbound", "new-5", isoFrom(t0 - 30 * 60 * 1000)),
      msg("outbound", "new-6", isoFrom(t0 - 20 * 60 * 1000)),
      msg("inbound", "new-7", isoFrom(t0 - 10 * 60 * 1000)),
      msg("outbound", "new-8", isoFrom(t0)),
    ];

    await withCap("a", "3h gap keeps only messages after the gap", async () => {
      const trimmed = trimThreadToCurrentConversation(gapMessages, null);
      const got = texts(trimmed);
      check(
        "a",
        "3h gap keeps only messages after the gap",
        got.join("|") === "new-5|new-6|new-7|new-8",
        got.join(","),
      );
    });

    await withCap("b", "gaps under 2h keep all messages", async () => {
      const close: ThreadMessage[] = [
        msg("inbound", "m1", isoFrom(t0 - 70 * 60 * 1000)),
        msg("outbound", "m2", isoFrom(t0 - 60 * 60 * 1000)),
        msg("inbound", "m3", isoFrom(t0 - 50 * 60 * 1000)),
        msg("outbound", "m4", isoFrom(t0 - 40 * 60 * 1000)),
        msg("inbound", "m5", isoFrom(t0 - 30 * 60 * 1000)),
        msg("outbound", "m6", isoFrom(t0 - 20 * 60 * 1000)),
        msg("inbound", "m7", isoFrom(t0 - 10 * 60 * 1000)),
        msg("outbound", "m8", isoFrom(t0)),
      ];
      const trimmed = trimThreadToCurrentConversation(close, null);
      const got = texts(trimmed);
      check(
        "b",
        "gaps under 2h keep all messages",
        got.join("|") === "m1|m2|m3|m4|m5|m6|m7|m8" &&
          trimmed[trimmed.length - 1]?.normalised_text === "m8",
        got.join(","),
      );
    });

    await withCap("c", "boundary time cuts earlier messages", async () => {
      const rows: ThreadMessage[] = [
        msg("inbound", "before", isoFrom(t0 - 50 * 60 * 1000)),
        msg("outbound", "at-boundary", isoFrom(t0 - 40 * 60 * 1000)),
        msg("inbound", "after", isoFrom(t0 - 10 * 60 * 1000)),
      ];
      const cut = trimThreadToCurrentConversation(
        rows,
        isoFrom(t0 - 40 * 60 * 1000),
      );
      const uncut = trimThreadToCurrentConversation(rows, null);
      check(
        "c",
        "boundary time cuts earlier messages; null does not cut",
        texts(cut).join("|") === "after" &&
          texts(uncut).join("|") === "before|at-boundary|after",
        `cut=${texts(cut).join(",")} uncut=${texts(uncut).join(",")}`,
      );
    });

    shop = await createShop();
    if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
    const peppermint = await createProduct(shop.businessId, "Peppermint", 400);
    const mintTea = await createProduct(shop.businessId, "Mint Tea", 400);
    const earlGrey = await createProduct(shop.businessId, "Earl Grey Supreme", 450);
    const teapot = await createProduct(shop.businessId, "Glass Teapot", 1800);

    await withCap("d", "CANCELLED order 2 days ago keeps only the new inbound", async () => {
      const buyer = await createCustomer(shop!.businessId);
      const threadId = randomUUID();
      const twoDays = isoFrom(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const twoDaysLater = isoFrom(Date.now() - 2 * 24 * 60 * 60 * 1000 + 5 * 60 * 1000);
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "1 earl grey and 1 teapot",
        createdAt: twoDays,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "outbound",
        text: "Here are the details for your current order: 1x Earl Grey Supreme, 1x Glass Teapot",
        createdAt: twoDaysLater,
      });
      await insertOrder({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        status: ORDER_STATUS.CANCELLED,
        createdAt: twoDaysLater,
        product: earlGrey,
        quantity: 1,
      });
      const nowIso = new Date().toISOString();
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "2 peppermint and 1 mint tea",
        createdAt: nowIso,
      });
      const ctx = await fetchThreadContext(admin, shop!.businessId, threadId);
      check(
        "d",
        "CANCELLED order 2 days ago keeps only the new inbound",
        ctx.length === 1 &&
          ctx[0]?.normalised_text === "2 peppermint and 1 mint tea",
        texts(ctx).join(" | "),
      );
    });

    await withCap("e", "PAID order 1h ago keeps only later messages", async () => {
      const buyer = await createCustomer(shop!.businessId);
      const threadId = randomUUID();
      const paidAt = isoFrom(Date.now() - 60 * 60 * 1000);
      const before = isoFrom(Date.now() - 70 * 60 * 1000);
      const afterOut = isoFrom(Date.now() - 20 * 60 * 1000);
      const afterIn = isoFrom(Date.now() - 5 * 60 * 1000);
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "1 peppermint",
        createdAt: before,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "outbound",
        text: "Here are the details for your current order: 1x Peppermint",
        createdAt: isoFrom(Date.now() - 65 * 60 * 1000),
      });
      await insertOrder({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        status: ORDER_STATUS.PAID,
        createdAt: paidAt,
        product: peppermint,
        quantity: 1,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "outbound",
        text: "Payment received.",
        createdAt: afterOut,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "2 mint tea please",
        createdAt: afterIn,
      });
      const ctx = await fetchThreadContext(admin, shop!.businessId, threadId);
      const got = texts(ctx);
      check(
        "e",
        "PAID order 1h ago keeps only later messages",
        got.join("|") === "Payment received.|2 mint tea please",
        got.join(" | "),
      );
    });

    await withCap("f", "REAL AI old draft items are not re-added", async () => {
      const buyer = await createCustomer(shop!.businessId);
      const threadId = randomUUID();
      const twoDays = isoFrom(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const twoDaysLater = isoFrom(Date.now() - 2 * 24 * 60 * 60 * 1000 + 5 * 60 * 1000);
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "1 earl grey supreme and 1 glass teapot",
        createdAt: twoDays,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "outbound",
        text: "Here are the details for your current order: 1x Earl Grey Supreme, 1x Glass Teapot",
        createdAt: twoDaysLater,
      });
      await insertOrder({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        status: ORDER_STATUS.CANCELLED,
        createdAt: twoDaysLater,
        product: earlGrey,
        quantity: 1,
      });
      const latest = "2 peppermint and 1 mint tea";
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: latest,
        createdAt: new Date().toISOString(),
      });
      aiCalls += 1;
      const parsed = await parseOrder({
        businessId: shop!.businessId,
        messageText: latest,
        threadId,
        preferredLanguage: "en",
        supabase: admin,
      });
      const hasPeppermint = parsed.items.some(
        (item) => itemMatches(item, peppermint) && item.quantity === 2,
      );
      const hasMint = parsed.items.some(
        (item) => itemMatches(item, mintTea) && item.quantity === 1,
      );
      const leaked = parsed.items.some(
        (item) => itemMatches(item, earlGrey) || itemMatches(item, teapot),
      );
      check(
        "f",
        "REAL AI old draft items are not re-added",
        parsed.items.length === 2 && hasPeppermint && hasMint && !leaked,
        JSON.stringify(
          parsed.items.map((item) => ({
            q: item.product_query,
            n: item.quantity,
            id: item.matched_product_id,
          })),
        ),
      );
    });

    await withCap("g", "REAL AI correction inside one session still works", async () => {
      const buyer = await createCustomer(shop!.businessId);
      const threadId = randomUUID();
      const firstAt = isoFrom(Date.now() - 3 * 60 * 1000);
      const summaryAt = isoFrom(Date.now() - 2 * 60 * 1000);
      const latest = "actually make it 3";
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "2 peppermint",
        createdAt: firstAt,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "outbound",
        text: "Here are the details for your current order: 2x Peppermint",
        createdAt: summaryAt,
      });
      await insertOrder({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        status: ORDER_STATUS.PENDING_CONFIRMATION,
        createdAt: summaryAt,
        product: peppermint,
        quantity: 2,
      });
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: latest,
        createdAt: new Date().toISOString(),
      });
      aiCalls += 1;
      const parsed = await parseOrder({
        businessId: shop!.businessId,
        messageText: latest,
        threadId,
        preferredLanguage: "en",
        supabase: admin,
      });
      const pepp = parsed.items.find((item) => itemMatches(item, peppermint));
      check(
        "g",
        "REAL AI correction inside one session still works",
        parsed.items.length === 1 && pepp?.quantity === 3,
        JSON.stringify(
          parsed.items.map((item) => ({
            q: item.product_query,
            n: item.quantity,
            id: item.matched_product_id,
          })),
        ),
      );
    });

    await withCap("h", "empty thread and single message stay unchanged", async () => {
      const emptyBuyer = await createCustomer(shop!.businessId);
      const emptyThread = randomUUID();
      const empty = await fetchThreadContext(
        admin,
        shop!.businessId,
        emptyThread,
      );
      const buyer = await createCustomer(shop!.businessId);
      const threadId = randomUUID();
      await insertMessage({
        shop: shop!,
        customerId: buyer.id,
        threadId,
        direction: "inbound",
        text: "hello",
        createdAt: new Date().toISOString(),
      });
      void emptyBuyer;
      const single = await fetchThreadContext(admin, shop!.businessId, threadId);
      check(
        "h",
        "empty thread and single message stay unchanged",
        empty.length === 0 &&
          single.length === 1 &&
          single[0]?.normalised_text === "hello",
        `empty=${empty.length} single=${texts(single).join(",")}`,
      );
    });

    await withCap("i", "boundary query error falls back without throwing", async () => {
      const now = Date.now();
      const rows: ThreadMessage[] = [
        msg("inbound", "old", isoFrom(now - 3 * 60 * 60 * 1000)),
        msg("inbound", "new", isoFrom(now)),
      ];
      const stub = failingBoundaryClient(rows);
      let threw = false;
      let ctx: ThreadMessage[] = [];
      try {
        ctx = await fetchThreadContext(stub, "biz", "thread");
      } catch {
        threw = true;
      }
      check(
        "i",
        "boundary query error falls back without throwing",
        !threw && texts(ctx).join("|") === "new",
        threw ? "threw" : texts(ctx).join(","),
      );
    });
  } finally {
    if (shop) {
      await deleteShop(shop);
      const { data: leftover } = await admin
        .from("businesses")
        .select("id, slug")
        .eq("id", shop.businessId)
        .maybeSingle();
      const { data: pilot } = await admin
        .from("businesses")
        .select("id, slug")
        .eq("slug", PILOT_SLUG)
        .maybeSingle();
      console.log(
        `cleanup leftover=${leftover ? leftover.slug : "none"} pilot=${pilot?.slug ?? "MISSING"}`,
      );
      if (leftover) {
        fail("cleanup", "leftover throwaway shop", leftover.slug as string);
      }
      if (pilot?.slug !== PILOT_SLUG) {
        fail("cleanup", "pilot shop missing");
      }
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e", "f", "g", "h", "i"]) {
    const p = results.filter((r) => r.caseId === caseId && r.ok).length;
    const f = results.filter((r) => r.caseId === caseId && !r.ok).length;
    const s = skipped.filter((r) => r.caseId === caseId).length;
    console.log(`CASE ${caseId}: passed=${p} failed=${f} skipped=${s}`);
  }
  console.log(
    `TOTAL passed=${passed} failed=${failed} skipped=${skipped.length} ai_calls=${aiCalls}`,
  );
  if (failed > 0 || skipped.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
