/**
 * Stale PENDING_CONFIRMATION draft: recap + ADD/NEW instead of mixing.
 * Throwaway ZZ-TEST-STALE-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe TEST read-only borrow.
 *
 *   npx --yes tsx scripts/verify-stale-draft.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { OrderParseResult } from "../src/lib/ai/tasks/order-parse.ts";
import {
  isDraftStale,
  maybeHandleStaleDraftAfterParse,
  STALE_DRAFT_AFTER_HOURS,
} from "../src/lib/orders/draft-lifecycle.ts";
import { createDraftOrderFromParse } from "../src/lib/orders/create-draft-order.ts";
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

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-STALE-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  whatsapp: string;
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
function skip(name: string, reason: string) {
  skipped.push(name);
  console.warn(`SKIP  ${name} — ${reason}`);
}
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

let fakePhoneSeq = 500;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("stale_prompt_at, stale_prompt_parse")
    .limit(1);
  if (error) {
    console.warn("DB stale-draft columns missing.", error.message);
    return false;
  }
  return true;
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-stale-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-stale-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzStale-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const whatsapp = fakePhone();

  const { data: pilot } = await admin
    .from("businesses")
    .select("stripe_connected_account_id, stripe_charges_enabled")
    .eq("slug", PILOT_SLUG)
    .maybeSingle();
  const connectAccountId =
    pilot?.stripe_connected_account_id && pilot.stripe_charges_enabled
      ? (pilot.stripe_connected_account_id as string)
      : null;

  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: Boolean(connectAccountId),
      stripe_transfers_capability_active: Boolean(connectAccountId),
      stripe_connected_account_id: connectAccountId,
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
      name: `ZZ-TEST-STALE ${tag}`,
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

function orderParse(
  product: { productId: string; variantId: string; name: string },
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
  product: { variantId: string; pricePence: number };
  quantity: number;
  stale: boolean;
}) {
  const threadId = randomUUID();
  const stamp = params.stale ? hoursAgo(3) : new Date().toISOString();
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: params.shop.businessId,
      customer_id: params.customerId,
      thread_id: threadId,
      channel: "whatsapp",
      status: "PENDING_CONFIRMATION",
      total_pence: params.product.pricePence * params.quantity,
      order_ref: `TF-ST${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: "collect",
      created_at: stamp,
      updated_at: stamp,
    })
    .select("id, order_ref, total_pence, thread_id, updated_at")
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
  return {
    id: order.id as string,
    threadId: order.thread_id as string,
    totalPence: order.total_pence as number,
    updatedAt: order.updated_at as string,
  };
}

async function readDraft(orderId: string) {
  const { data } = await admin
    .from("orders")
    .select(
      "id, status, total_pence, stale_prompt_at, stale_prompt_parse, updated_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  return data;
}

async function readItems(orderId: string) {
  const { data } = await admin
    .from("order_items")
    .select("product_variant_id, quantity")
    .eq("order_id", orderId);
  return data ?? [];
}

async function lastBuyerText(customerId: string): Promise<string> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text, direction, created_at")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data?.normalised_text as string | null) ?? "";
}

async function inbound(params: {
  shop: Shop;
  buyer: { id: string; phone: string };
  threadId: string;
  text: string;
  parse: OrderParseResult;
}) {
  const reply = await tryHandleDraftReply({
    businessId: params.shop.businessId,
    customerId: params.buyer.id,
    customerPhoneE164: params.buyer.phone,
    threadId: params.threadId,
    messageText: params.text,
    supabase: admin,
  });
  if (reply.handled) {
    return { stage: "reply" as const, reply };
  }
  const stale = await maybeHandleStaleDraftAfterParse({
    supabase: admin,
    businessId: params.shop.businessId,
    customerId: params.buyer.id,
    customerPhoneE164: params.buyer.phone,
    threadId: params.threadId,
    messageText: params.text,
    parseResult: params.parse,
  });
  if (stale.handled) {
    return { stage: "stale" as const, stale };
  }
  if (params.parse.intent === "order") {
    const outcome = await createDraftOrderFromParse({
      businessId: params.shop.businessId,
      customerId: params.buyer.id,
      customerPhoneE164: params.buyer.phone,
      threadId: params.threadId,
      parseResult: params.parse,
      supabase: admin,
    });
    return { stage: "draft" as const, outcome };
  }
  return { stage: "fallthrough" as const };
}

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  const ready = await columnsReady();
  const skipReason =
    "stale_prompt_at / stale_prompt_parse columns not applied yet";

  try {
    check(
      "isDraftStale 2h constant",
      STALE_DRAFT_AFTER_HOURS === 2 &&
        isDraftStale(hoursAgo(2)) &&
        !isDraftStale(hoursAgo(1)),
    );

    shop = await createShop();
    const tea = await createProduct(shop.businessId, "Stale Tea", 1000);
    const mug = await createProduct(shop.businessId, "Stale Mug", 1500);

    // a. fresh draft (<2h) + new order -> unchanged (update in place)
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        product: tea,
        quantity: 1,
        stale: false,
      });
      const result = await inbound({
        shop,
        buyer,
        threadId: draft.threadId,
        text: "2 more teas",
        parse: orderParse(tea, 2),
      });
      const after = await admin
        .from("orders")
        .select("id, status, total_pence")
        .eq("id", draft.id)
        .maybeSingle();
      const items = await readItems(draft.id);
      check(
        "a. fresh draft + new order updates same draft",
        result.stage === "draft" &&
          after.data?.status === "PENDING_CONFIRMATION" &&
          after.data?.total_pence === 2000 &&
          items.length === 1 &&
          items[0]?.quantity === 2,
        JSON.stringify({ result, after: after.data, items }),
      );
    }

    // c. stale + question -> unchanged
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      const questionParse: OrderParseResult = {
        intent: "question",
        confidence: 1,
        language: "en",
        needs_clarification: false,
        clarification_message: null,
        items: [],
      };
      const result = await inbound({
        shop,
        buyer,
        threadId: draft.threadId,
        text: "Do you ship to France?",
        parse: questionParse,
      });
      const after = await admin
        .from("orders")
        .select("status, total_pence")
        .eq("id", draft.id)
        .maybeSingle();
      const items = await readItems(draft.id);
      const outbound = await lastBuyerText(buyer.id);
      check(
        "c. stale + question leaves draft unchanged",
        result.stage === "fallthrough" &&
          after.data?.status === "PENDING_CONFIRMATION" &&
          after.data?.total_pence === 1000 &&
          items[0]?.quantity === 1 &&
          !/Welcome back/i.test(outbound),
        JSON.stringify({ result, after: after.data, items, outbound }),
      );
    }

    // d. stale + YES -> old draft confirmed
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      const result = await inbound({
        shop,
        buyer,
        threadId: draft.threadId,
        text: "YES",
        parse: orderParse(tea, 1),
      });
      const after = await admin
        .from("orders")
        .select("status, total_pence")
        .eq("id", draft.id)
        .maybeSingle();
      const outbound = await lastBuyerText(buyer.id);
      const confirmed =
        result.stage === "reply" &&
        result.reply.handled === true &&
        (after.data?.status === "AWAITING_PAYMENT" ||
          after.data?.status === "PENDING_CONFIRMATION");
      check(
        "d. stale + YES confirms the old draft",
        confirmed &&
          after.data?.total_pence === 1000 &&
          !/Welcome back/i.test(outbound) &&
          (after.data?.status === "AWAITING_PAYMENT" ||
            /pay|payment|unavailable/i.test(outbound)),
        JSON.stringify({ result, after: after.data, outbound }),
      );
    }

    const migrationCases = [
      "b. stale draft + new order recap",
      "e. ADD merges items",
      "f. NEW cancels old quietly",
      "g. CANCEL clears fields",
      "h. French recap and AJOUTER",
      "i. send failure saves nothing",
    ];

    if (!ready) {
      for (const name of migrationCases) skip(name, skipReason);
    } else {
      // b. stale + new order -> recap, draft untouched
      const buyerB = await createCustomer(shop.businessId, "en");
      const draftB = await seedDraft({
        shop,
        customerId: buyerB.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      const beforeB = await readDraft(draftB.id);
      const resultB = await inbound({
        shop,
        buyer: buyerB,
        threadId: draftB.threadId,
        text: "1 mug please",
        parse: orderParse(mug, 1),
      });
      const afterB = await readDraft(draftB.id);
      const itemsB = await readItems(draftB.id);
      const textB = await lastBuyerText(buyerB.id);
      check(
        "b. stale draft + new order recap",
        resultB.stage === "stale" &&
          afterB?.status === "PENDING_CONFIRMATION" &&
          afterB?.total_pence === 1000 &&
          itemsB.length === 1 &&
          itemsB[0]?.quantity === 1 &&
          Boolean(afterB?.stale_prompt_at) &&
          /Welcome back/i.test(textB) &&
          /ADD/.test(textB) &&
          /NEW/.test(textB) &&
          /CANCEL/.test(textB) &&
          /Stale Tea/.test(textB) &&
          /Stale Mug/.test(textB),
        JSON.stringify({ resultB, beforeB, afterB, itemsB, textB }),
      );

      // e. ADD -> merged
      const buyerE = await createCustomer(shop.businessId, "en");
      const draftE = await seedDraft({
        shop,
        customerId: buyerE.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      await inbound({
        shop,
        buyer: buyerE,
        threadId: draftE.threadId,
        text: "2 teas please",
        parse: orderParse(tea, 2),
      });
      const addResult = await inbound({
        shop,
        buyer: buyerE,
        threadId: draftE.threadId,
        text: "ADD",
        parse: orderParse(tea, 2),
      });
      const afterE = await readDraft(draftE.id);
      const itemsE = await readItems(draftE.id);
      const textE = await lastBuyerText(buyerE.id);
      check(
        "e. ADD merges items",
        addResult.stage === "reply" &&
          afterE?.status === "PENDING_CONFIRMATION" &&
          afterE?.total_pence === 3000 &&
          itemsE[0]?.quantity === 3 &&
          afterE?.stale_prompt_at == null &&
          afterE?.stale_prompt_parse == null &&
          /draft order/i.test(textE),
        JSON.stringify({ addResult, afterE, itemsE, textE }),
      );

      // f. NEW -> old cancelled quietly, new draft
      const buyerF = await createCustomer(shop.businessId, "en");
      const draftF = await seedDraft({
        shop,
        customerId: buyerF.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      await inbound({
        shop,
        buyer: buyerF,
        threadId: draftF.threadId,
        text: "1 mug please",
        parse: orderParse(mug, 1),
      });
      const newResult = await inbound({
        shop,
        buyer: buyerF,
        threadId: draftF.threadId,
        text: "NEW",
        parse: orderParse(mug, 1),
      });
      const oldF = await readDraft(draftF.id);
      const { data: draftsF } = await admin
        .from("orders")
        .select("id, status, total_pence")
        .eq("thread_id", draftF.threadId)
        .eq("status", "PENDING_CONFIRMATION");
      const newDraft = draftsF?.[0];
      const newItems = newDraft ? await readItems(newDraft.id as string) : [];
      const textF = await lastBuyerText(buyerF.id);
      check(
        "f. NEW cancels old quietly",
        newResult.stage === "reply" &&
          oldF?.status === "CANCELLED" &&
          oldF?.stale_prompt_at == null &&
          draftsF?.length === 1 &&
          newDraft?.id !== draftF.id &&
          newDraft?.total_pence === 1500 &&
          newItems[0]?.product_variant_id === mug.variantId &&
          /draft order/i.test(textF) &&
          !/cancelled/i.test(textF),
        JSON.stringify({ newResult, oldF, draftsF, newItems, textF }),
      );

      // g. CANCEL -> cancelled, fields cleared
      const buyerG = await createCustomer(shop.businessId, "en");
      const draftG = await seedDraft({
        shop,
        customerId: buyerG.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      await inbound({
        shop,
        buyer: buyerG,
        threadId: draftG.threadId,
        text: "1 mug please",
        parse: orderParse(mug, 1),
      });
      const cancelResult = await inbound({
        shop,
        buyer: buyerG,
        threadId: draftG.threadId,
        text: "CANCEL",
        parse: orderParse(mug, 1),
      });
      const afterG = await readDraft(draftG.id);
      check(
        "g. CANCEL clears fields",
        cancelResult.stage === "reply" &&
          afterG?.status === "CANCELLED" &&
          afterG?.stale_prompt_at == null &&
          afterG?.stale_prompt_parse == null,
        JSON.stringify({ cancelResult, afterG }),
      );

      // h. French buyer
      const buyerH = await createCustomer(shop.businessId, "fr");
      const draftH = await seedDraft({
        shop,
        customerId: buyerH.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      await inbound({
        shop,
        buyer: buyerH,
        threadId: draftH.threadId,
        text: "1 mug s'il vous plait",
        parse: orderParse(mug, 1, "fr"),
      });
      const textH = await lastBuyerText(buyerH.id);
      const addH = await inbound({
        shop,
        buyer: buyerH,
        threadId: draftH.threadId,
        text: "AJOUTER",
        parse: orderParse(mug, 1, "fr"),
      });
      const afterH = await readDraft(draftH.id);
      const itemsH = await readItems(draftH.id);
      check(
        "h. French recap and AJOUTER",
        /Bon retour/i.test(textH) &&
          /AJOUTER/.test(textH) &&
          /NOUVELLE/.test(textH) &&
          addH.stage === "reply" &&
          afterH?.status === "PENDING_CONFIRMATION" &&
          afterH?.total_pence === 2500 &&
          itemsH.length === 2 &&
          afterH?.stale_prompt_at == null,
        JSON.stringify({ textH, addH, afterH, itemsH }),
      );

      // i. send failure -> nothing saved
      const buyerI = await createCustomer(shop.businessId, "en");
      const draftI = await seedDraft({
        shop,
        customerId: buyerI.id,
        product: tea,
        quantity: 1,
        stale: true,
      });
      await admin
        .from("businesses")
        .update({ whatsapp_phone_e164: null })
        .eq("id", shop.businessId);
      const resultI = await inbound({
        shop,
        buyer: buyerI,
        threadId: draftI.threadId,
        text: "1 mug please",
        parse: orderParse(mug, 1),
      });
      await admin
        .from("businesses")
        .update({ whatsapp_phone_e164: shop.whatsapp })
        .eq("id", shop.businessId);
      const afterI = await readDraft(draftI.id);
      const itemsI = await readItems(draftI.id);
      check(
        "i. send failure saves nothing",
        resultI.stage === "stale" &&
          afterI?.status === "PENDING_CONFIRMATION" &&
          afterI?.total_pence === 1000 &&
          itemsI[0]?.quantity === 1 &&
          afterI?.stale_prompt_at == null &&
          afterI?.stale_prompt_parse == null,
        JSON.stringify({ resultI, afterI, itemsI }),
      );
    }
  } catch (error) {
    fail(
      "verify crashed",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    if (shop) {
      await deleteShop(shop).catch((error) => {
        console.error(
          "cleanup failed",
          error instanceof Error ? error.message : String(error),
        );
      });
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nNUMBERS: ${passed} passed / ${failed} failed / ${skipped.length} skipped`,
  );
  console.log(`elapsed_ms=${Date.now() - started}`);
  if (failed) process.exit(1);
}

await main();
