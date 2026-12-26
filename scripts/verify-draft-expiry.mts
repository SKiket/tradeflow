/**
 * Quiet 24h draft expiry + one-time "last time" line.
 * Throwaway ZZ-TEST-EXPIRY-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 * Does not call runPaymentChase. Does not apply migrations.
 *
 *   npx --yes tsx scripts/verify-draft-expiry.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { OrderParseResult } from "../src/lib/ai/tasks/order-parse.ts";
import { t } from "../src/lib/i18n/index.ts";
import {
  createDraftOrderFromParse,
  formatDraftItemLines,
} from "../src/lib/orders/create-draft-order.ts";
import {
  draftWeekdayName,
  expireStaleDrafts,
} from "../src/lib/orders/draft-lifecycle.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { tryHandleDraftReply } from "../src/lib/webhooks/handlers/whatsapp.ts";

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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-EXPIRY-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  sellerPhone: string;
  whatsappPhone: string;
};

type Product = {
  productId: string;
  variantId: string;
  name: string;
  pricePence: number;
};

const results: Array<{
  ok: boolean;
  skipped?: boolean;
  name: string;
  detail: string;
}> = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(name: string, detail = "") {
  results.push({ ok: true, skipped: true, name, detail });
  console.log(`SKIP  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

let fakePhoneSeq = 720;
function fakePhone(): string {
  fakePhoneSeq += 1;
  const n = fakePhoneSeq;
  if (n < 0 || n > 999) throw new Error("fake phone out of reserved range");
  return `+447700900${String(n).padStart(3, "0")}`;
}

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}
function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("draft_expired_at, draft_last_time_shown_at")
    .limit(1);
  return !error;
}

async function createShop(suffix = ""): Promise<Shop> {
  const slug = `zz-test-expiry-${tag}${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-expiry-${tag}${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzExpiry-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const sellerPhone = fakePhone();
  const whatsappPhone = fakePhone();
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: created.user.id,
      name: `${NAME}${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: whatsappPhone,
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: false,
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
    sellerPhone,
    whatsappPhone,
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
  await admin.from("pending_replays").delete().eq("business_id", shop.businessId);
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createCustomer(businessId: string, lang: "en" | "fr") {
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: `ZZ-TEST-EXPIRY ${tag}`,
      preferred_language: lang,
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
) {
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
    .select("id, reserved_quantity")
    .single();
  if (vErr) throw vErr;
  return {
    productId: product.id as string,
    variantId: variant.id as string,
    name: product.name as string,
    pricePence: product.price_pence as number,
  } satisfies Product;
}

function orderParse(
  product: Product,
  quantity: number,
  language = "en",
): OrderParseResult {
  return {
    intent: "order",
    confidence: 1,
    language,
    needs_clarification: false,
    clarification_message: null,
    items: [
      {
        product_query: product.name,
        variant_query: "Default",
        quantity,
        matched_product_id: product.productId,
        matched_variant_id: product.variantId,
        match_confidence: 1,
      },
    ],
  };
}

async function seedDraft(params: {
  shop: Shop;
  customerId: string;
  items: Array<{ variantId: string; pricePence: number; quantity?: number }>;
  hoursOld: number;
  status?: string;
  createdAt?: string;
  draftExpiredAt?: string | null;
}) {
  const threadId = randomUUID();
  const stamp = params.createdAt ?? hoursAgo(params.hoursOld);
  const total = params.items.reduce(
    (sum, item) => sum + item.pricePence * (item.quantity ?? 1),
    0,
  );
  const insert: Record<string, unknown> = {
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    thread_id: threadId,
    channel: "whatsapp",
    status: params.status ?? "PENDING_CONFIRMATION",
    total_pence: total,
    order_ref: `TF-EX${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    delivery_method: "collect",
    created_at: stamp,
    updated_at: stamp,
  };
  if (params.draftExpiredAt !== undefined) {
    insert.draft_expired_at = params.draftExpiredAt;
  }
  const { data: order, error } = await admin
    .from("orders")
    .insert(insert)
    .select("id, thread_id, created_at, updated_at, status")
    .single();
  if (error) throw error;
  for (const item of params.items) {
    const { error: itemErr } = await admin.from("order_items").insert({
      order_id: order.id,
      business_id: params.shop.businessId,
      product_variant_id: item.variantId,
      quantity: item.quantity ?? 1,
      unit_price_pence: item.pricePence,
    });
    if (itemErr) throw itemErr;
  }
  return {
    id: order.id as string,
    threadId: order.thread_id as string,
    createdAt: order.created_at as string,
    updatedAt: order.updated_at as string,
  };
}

async function loadOrder(id: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, status, draft_expired_at, draft_last_time_shown_at, updated_at, created_at",
    )
    .eq("id", id)
    .single();
  if (error) throw error;
  return data;
}

async function itemCount(orderId: string) {
  const { count } = await admin
    .from("order_items")
    .select("id", { count: "exact", head: true })
    .eq("order_id", orderId);
  return count ?? 0;
}

async function messageCount(businessId: string) {
  const { count } = await admin
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId);
  return count ?? 0;
}

async function historyCancelCount(orderId: string) {
  const { count } = await admin
    .from("order_status_history")
    .select("id", { count: "exact", head: true })
    .eq("order_id", orderId)
    .eq("from_status", "PENDING_CONFIRMATION")
    .eq("to_status", "CANCELLED");
  return count ?? 0;
}

async function sellerTexts(shop: Shop): Promise<string[]> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("business_id", shop.businessId)
    .eq("delivery_audience", "seller");
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

function leftoverLine(
  lang: string,
  createdAt: string,
  items: Array<{
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPricePence: number;
  }>,
) {
  return t("draft.last_time_line", lang, {
    day: draftWeekdayName(createdAt, lang),
    items: formatDraftItemLines(items),
  });
}

function confirmationText(outcome: {
  action: string;
  confirmationMessage?: string;
}) {
  if (
    (outcome.action === "draft_created" || outcome.action === "draft_updated") &&
    outcome.confirmationMessage
  ) {
    return outcome.confirmationMessage;
  }
  return "";
}

const CASE_NAMES = [
  "a. draft 23h old is not expired",
  "b. draft 25h old expires quietly",
  "c. scoped expiry leaves another shop alone",
  "d. EN last-time line after return",
  "e. FR last-time line after return",
  "f. overlapping items omitted from last-time line",
  "g. last-time line shown once",
  "h. expiry older than 7 days has no last-time line",
  "i. buyer-cancelled draft has no last-time line",
  "j. send failure leaves last-time unshown",
  "k. AWAITING_PAYMENT untouched by expiry pass",
];

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];

  try {
    const ready = await columnsReady();
    if (!ready) {
      for (const name of CASE_NAMES) {
        skip(name, "draft_expired_at / draft_last_time_shown_at not applied yet");
      }
      return;
    }

    const shop = await createShop();
    shops.push(shop);
    const tea = await createProduct(shop.businessId, "Expiry Tea", 1000);
    const mug = await createProduct(shop.businessId, "Expiry Mug", 800);

    // a. 23h old -> not expired
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 23,
      });
      const beforeMsgs = await messageCount(shop.businessId);
      const n = await expireStaleDrafts(admin, { businessId: shop.businessId });
      const after = await loadOrder(draft.id);
      check(
        CASE_NAMES[0],
        n === 0 &&
          after.status === "PENDING_CONFIRMATION" &&
          after.draft_expired_at == null &&
          (await messageCount(shop.businessId)) === beforeMsgs,
        JSON.stringify({ n, status: after.status, expired: after.draft_expired_at }),
      );
    }

    // b. 25h old -> quiet cancel
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
      });
      const beforeMsgs = await messageCount(shop.businessId);
      const n = await expireStaleDrafts(admin, { businessId: shop.businessId });
      const after = await loadOrder(draft.id);
      const { data: variant } = await admin
        .from("product_variants")
        .select("reserved_quantity")
        .eq("id", tea.variantId)
        .single();
      check(
        CASE_NAMES[1],
        n >= 1 &&
          after.status === "CANCELLED" &&
          Boolean(after.draft_expired_at) &&
          (await historyCancelCount(draft.id)) === 1 &&
          (await itemCount(draft.id)) === 1 &&
          (await messageCount(shop.businessId)) === beforeMsgs &&
          Number(variant?.reserved_quantity ?? -1) === 0,
        JSON.stringify({
          n,
          status: after.status,
          expired: after.draft_expired_at,
          items: await itemCount(draft.id),
          msgs: await messageCount(shop.businessId),
          beforeMsgs,
        }),
      );
    }

    // c. scoped expiry does not touch another shop
    {
      const other = await createShop("-b");
      shops.push(other);
      const otherTea = await createProduct(other.businessId, "Other Tea", 900);
      const buyerA = await createCustomer(shop.businessId, "en");
      const buyerB = await createCustomer(other.businessId, "en");
      const draftA = await seedDraft({
        shop,
        customerId: buyerA.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
      });
      const draftB = await seedDraft({
        shop: other,
        customerId: buyerB.id,
        items: [{ variantId: otherTea.variantId, pricePence: otherTea.pricePence }],
        hoursOld: 25,
      });
      await expireStaleDrafts(admin, { businessId: shop.businessId });
      const afterA = await loadOrder(draftA.id);
      const afterB = await loadOrder(draftB.id);
      check(
        CASE_NAMES[2],
        afterA.status === "CANCELLED" &&
          Boolean(afterA.draft_expired_at) &&
          afterB.status === "PENDING_CONFIRMATION" &&
          afterB.draft_expired_at == null,
        JSON.stringify({ afterA, afterB }),
      );
    }

    // d. buyer returns, EN last-time line
    let buyerD: { id: string; phone: string } | null = null;
    let threadD = "";
    let expiredD: { id: string; createdAt: string } | null = null;
    {
      buyerD = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyerD.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
      });
      threadD = draft.threadId;
      expiredD = { id: draft.id, createdAt: draft.createdAt };
      await expireStaleDrafts(admin, { businessId: shop.businessId });
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyerD.id,
        customerPhoneE164: buyerD.phone,
        threadId: draft.threadId,
        parseResult: orderParse(mug, 1, "en"),
        supabase: admin,
      });
      const expected = leftoverLine("en", draft.createdAt, [
        {
          productName: tea.name,
          variantLabel: "Default",
          quantity: 1,
          unitPricePence: tea.pricePence,
        },
      ]);
      const actual = confirmationText(outcome);
      const old = await loadOrder(draft.id);
      const seller = await sellerTexts(shop);
      check(
        CASE_NAMES[3],
        outcome.action === "draft_created" &&
          actual.startsWith(expected) &&
          actual.includes("Expiry Tea") &&
          actual.includes(draftWeekdayName(draft.createdAt, "en")) &&
          Boolean(old.draft_last_time_shown_at) &&
          seller.every((text) => !text.includes("By the way, on ")),
        JSON.stringify({ actual, expected, action: outcome.action, old }),
      );
    }

    // e. French buyer
    {
      const buyer = await createCustomer(shop.businessId, "fr");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
      });
      await expireStaleDrafts(admin, { businessId: shop.businessId });
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draft.threadId,
        parseResult: orderParse(mug, 1, "fr"),
        supabase: admin,
      });
      const expected = leftoverLine("fr", draft.createdAt, [
        {
          productName: tea.name,
          variantLabel: "Default",
          quantity: 1,
          unitPricePence: tea.pricePence,
        },
      ]);
      const actual = confirmationText(outcome);
      check(
        CASE_NAMES[4],
        outcome.action === "draft_created" &&
          actual.startsWith(expected) &&
          actual.includes(draftWeekdayName(draft.createdAt, "fr")) &&
          actual.includes("Au fait"),
        JSON.stringify({ actual, expected, action: outcome.action }),
      );
    }

    // f. overlapping items dropped; all overlap -> no line
    {
      const buyerPartial = await createCustomer(shop.businessId, "en");
      const draftPartial = await seedDraft({
        shop,
        customerId: buyerPartial.id,
        items: [
          { variantId: tea.variantId, pricePence: tea.pricePence },
          { variantId: mug.variantId, pricePence: mug.pricePence },
        ],
        hoursOld: 25,
      });
      await expireStaleDrafts(admin, { businessId: shop.businessId });
      const partial = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyerPartial.id,
        customerPhoneE164: buyerPartial.phone,
        threadId: draftPartial.threadId,
        parseResult: orderParse(tea, 1, "en"),
        supabase: admin,
      });
      const expected = leftoverLine("en", draftPartial.createdAt, [
        {
          productName: mug.name,
          variantLabel: "Default",
          quantity: 1,
          unitPricePence: mug.pricePence,
        },
      ]);
      const actualPartial = confirmationText(partial);

      const buyerAll = await createCustomer(shop.businessId, "en");
      const draftAll = await seedDraft({
        shop,
        customerId: buyerAll.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
      });
      await expireStaleDrafts(admin, { businessId: shop.businessId });
      const all = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyerAll.id,
        customerPhoneE164: buyerAll.phone,
        threadId: draftAll.threadId,
        parseResult: orderParse(tea, 2, "en"),
        supabase: admin,
      });
      const actualAll = confirmationText(all);
      check(
        CASE_NAMES[5],
        actualPartial.startsWith(expected) &&
          !actualPartial.split("\n\n")[0]?.includes("Expiry Tea") &&
          all.action === "draft_created" &&
          !actualAll.includes("By the way, on "),
        JSON.stringify({ actualPartial, expected, actualAll }),
      );
    }

    // g. second new draft after d -> no line
    {
      if (!buyerD || !threadD || !expiredD) {
        fail(CASE_NAMES[6], "case d did not set up");
      } else {
        const cancel = await tryHandleDraftReply({
          businessId: shop.businessId,
          customerId: buyerD.id,
          customerPhoneE164: buyerD.phone,
          threadId: threadD,
          messageText: "CANCEL",
          supabase: admin,
        });
        const outcome = await createDraftOrderFromParse({
          businessId: shop.businessId,
          customerId: buyerD.id,
          customerPhoneE164: buyerD.phone,
          threadId: threadD,
          parseResult: orderParse(tea, 1, "en"),
          supabase: admin,
        });
        const actual = confirmationText(outcome);
        check(
          CASE_NAMES[6],
          cancel.handled &&
            outcome.action === "draft_created" &&
            !actual.includes("By the way, on "),
          JSON.stringify({ actual, action: outcome.action, cancel }),
        );
      }
    }

    // h. expired more than 7 days ago
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const oldStamp = daysAgo(8);
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 8 * 24,
        status: "CANCELLED",
        createdAt: oldStamp,
        draftExpiredAt: oldStamp,
      });
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draft.threadId,
        parseResult: orderParse(mug, 1, "en"),
        supabase: admin,
      });
      const actual = confirmationText(outcome);
      check(
        CASE_NAMES[7],
        outcome.action === "draft_created" && !actual.includes("By the way, on "),
        JSON.stringify({ actual, action: outcome.action }),
      );
    }

    // i. buyer CANCEL then later new order -> no line
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 1,
      });
      const cancel = await tryHandleDraftReply({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draft.threadId,
        messageText: "CANCEL",
        supabase: admin,
      });
      const after = await loadOrder(draft.id);
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draft.threadId,
        parseResult: orderParse(mug, 1, "en"),
        supabase: admin,
      });
      const actual = confirmationText(outcome);
      check(
        CASE_NAMES[8],
        cancel.handled &&
          after.status === "CANCELLED" &&
          after.draft_expired_at == null &&
          outcome.action === "draft_created" &&
          !actual.includes("By the way, on "),
        JSON.stringify({ actual, after, action: outcome.action }),
      );
    }

    // j. send failure leaves shown_at null
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
      });
      await expireStaleDrafts(admin, { businessId: shop.businessId });
      await admin
        .from("businesses")
        .update({ whatsapp_phone_e164: null })
        .eq("id", shop.businessId);
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draft.threadId,
        parseResult: orderParse(mug, 1, "en"),
        supabase: admin,
      });
      await admin
        .from("businesses")
        .update({ whatsapp_phone_e164: shop.whatsappPhone })
        .eq("id", shop.businessId);
      const old = await loadOrder(draft.id);
      const sendFailed =
        (outcome.action === "draft_created" ||
          outcome.action === "draft_updated") &&
        Boolean(outcome.sendError);
      check(
        CASE_NAMES[9],
        sendFailed && old.draft_last_time_shown_at == null,
        JSON.stringify({ outcome, shown: old.draft_last_time_shown_at }),
      );
    }

    // k. AWAITING_PAYMENT untouched
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        items: [{ variantId: tea.variantId, pricePence: tea.pricePence }],
        hoursOld: 25,
        status: "AWAITING_PAYMENT",
      });
      const n = await expireStaleDrafts(admin, { businessId: shop.businessId });
      const after = await loadOrder(draft.id);
      check(
        CASE_NAMES[10],
        after.status === "AWAITING_PAYMENT" && after.draft_expired_at == null,
        JSON.stringify({ n, after }),
      );
    }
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

  const passed = results.filter((r) => r.ok && !r.skipped).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nNUMBERS: ${passed} passed / ${failed} failed / ${skipped} skipped`);
  console.log(`elapsed_ms=${Date.now() - started}`);
  if (failed) process.exit(1);
}

await main();
