/**
 * Welcome-back line on stale delivery-choice drafts.
 * Throwaway ZZ-TEST-WELCOME-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 *
 *   npx --yes tsx scripts/verify-welcome-back.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { OrderParseResult } from "../src/lib/ai/tasks/order-parse.ts";
import { t } from "../src/lib/i18n/index.ts";
import {
  liveServiceEstimate,
  liveStandardEstimate,
  loadDispatchSchedule,
} from "../src/lib/orders/delivery-estimate.ts";
import { parseShopDeliverySettings } from "../src/lib/orders/delivery-options.ts";
import {
  buildDraftConfirmationText,
  createDraftOrderFromParse,
} from "../src/lib/orders/create-draft-order.ts";
import { draftWeekdayName } from "../src/lib/orders/draft-lifecycle.ts";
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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-WELCOME-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  sellerPhone: string;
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

let fakePhoneSeq = 600;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

async function createShop(nextDay: boolean): Promise<Shop> {
  const slug = `zz-test-welcome-${tag}${nextDay ? "-nd" : ""}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-welcome-${tag}${nextDay ? "-nd" : ""}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzWelcome-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const sellerPhone = fakePhone();
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: created.user.id,
      name: `${NAME}${nextDay ? "-nd" : ""}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      next_day_enabled: nextDay,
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
      name: `ZZ-TEST-WELCOME ${tag}`,
      preferred_language: lang,
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return { id: data.id as string, phone: data.phone_e164 as string };
}

async function createProduct(businessId: string) {
  const { data: product, error } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: "Welcome Tea",
      price_pence: 1000,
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
  variantId: string;
  pricePence: number;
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
      total_pence: params.pricePence,
      order_ref: `TF-WB${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: null,
      created_at: stamp,
      updated_at: stamp,
    })
    .select("id, thread_id, created_at, updated_at")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: params.shop.businessId,
    product_variant_id: params.variantId,
    quantity: 1,
    unit_price_pence: params.pricePence,
  });
  if (itemErr) throw itemErr;
  return {
    id: order.id as string,
    threadId: order.thread_id as string,
    createdAt: order.created_at as string,
    updatedAt: order.updated_at as string,
  };
}

async function expectedBody(params: {
  shop: Shop;
  lang: string;
  quantity: number;
  pricePence: number;
  nextDay: boolean;
}) {
  const { data: biz } = await admin
    .from("businesses")
    .select(
      "delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence, next_day_enabled",
    )
    .eq("id", params.shop.businessId)
    .single();
  const settings = parseShopDeliverySettings(biz ?? {});
  const schedule = await loadDispatchSchedule(admin, params.shop.businessId);
  return buildDraftConfirmationText(
    [
      {
        productName: "Welcome Tea",
        variantLabel: "Default",
        quantity: params.quantity,
        unitPricePence: params.pricePence,
      },
    ],
    params.pricePence * params.quantity,
    params.lang,
    settings,
    null,
    undefined,
    liveStandardEstimate(schedule),
    liveServiceEstimate(schedule, "next_day"),
  );
}

async function sellerTexts(shop: Shop): Promise<string[]> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text, delivery_audience")
    .eq("business_id", shop.businessId)
    .eq("delivery_audience", "seller");
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];

  try {
    const shop = await createShop(false);
    shops.push(shop);
    const tea = await createProduct(shop.businessId);
    const buyer = await createCustomer(shop.businessId, "en");

    const { data: sellerCustomer } = await admin
      .from("customers")
      .insert({
        business_id: shop.businessId,
        phone_e164: shop.sellerPhone,
        name: `ZZ-TEST-WELCOME seller ${tag}`,
        preferred_language: "en",
        last_customer_message_at: new Date().toISOString(),
      })
      .select("id")
      .single();

    // a. fresh draft -> no welcome-back line, byte-identical
    {
      const draft = await seedDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        stale: false,
      });
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draft.threadId,
        parseResult: orderParse(tea, 2),
        supabase: admin,
      });
      const expected = await expectedBody({
        shop,
        lang: "en",
        quantity: 2,
        pricePence: tea.pricePence,
        nextDay: false,
      });
      const actual =
        outcome.action === "draft_updated" || outcome.action === "draft_created"
          ? outcome.confirmationMessage
          : "";
      check(
        "a. fresh draft delivery message unchanged",
        actual === expected &&
          !actual.includes("Welcome back") &&
          actual.startsWith("Here's your draft order:"),
        JSON.stringify({ actual, expected, action: outcome.action }),
      );
    }

    // b. stale draft -> EN welcome-back line
    {
      const buyerB = await createCustomer(shop.businessId, "en");
      const draft = await seedDraft({
        shop,
        customerId: buyerB.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        stale: true,
      });
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyerB.id,
        customerPhoneE164: buyerB.phone,
        threadId: draft.threadId,
        parseResult: orderParse(tea, 2),
        supabase: admin,
      });
      const body = await expectedBody({
        shop,
        lang: "en",
        quantity: 2,
        pricePence: tea.pricePence,
        nextDay: false,
      });
      const day = draftWeekdayName(draft.createdAt, "en");
      const welcome = t("draft.welcome_back_line", "en", { day });
      const actual =
        outcome.action === "draft_updated" || outcome.action === "draft_created"
          ? outcome.confirmationMessage
          : "";
      check(
        "b. stale draft EN welcome-back line",
        actual === `${welcome}\n\n${body}` &&
          actual.startsWith(`Welcome back, here's your order from ${day}.`),
        JSON.stringify({ actual, welcome, body, day, updatedAt: draft.updatedAt }),
      );
    }

    // c. stale draft, French buyer
    {
      const buyerC = await createCustomer(shop.businessId, "fr");
      const draft = await seedDraft({
        shop,
        customerId: buyerC.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        stale: true,
      });
      const outcome = await createDraftOrderFromParse({
        businessId: shop.businessId,
        customerId: buyerC.id,
        customerPhoneE164: buyerC.phone,
        threadId: draft.threadId,
        parseResult: orderParse(tea, 2, "fr"),
        supabase: admin,
      });
      const body = await expectedBody({
        shop,
        lang: "fr",
        quantity: 2,
        pricePence: tea.pricePence,
        nextDay: false,
      });
      const day = draftWeekdayName(draft.createdAt, "fr");
      const welcome = t("draft.welcome_back_line", "fr", { day });
      const actual =
        outcome.action === "draft_updated" || outcome.action === "draft_created"
          ? outcome.confirmationMessage
          : "";
      check(
        "c. stale draft FR welcome-back line",
        actual === `${welcome}\n\n${body}` &&
          actual.startsWith(`Bon retour, voici votre commande de ${day}.`),
        JSON.stringify({ actual, welcome, body, day }),
      );
    }

    // d. next-day variant
    {
      const shopNd = await createShop(true);
      shops.push(shopNd);
      const teaNd = await createProduct(shopNd.businessId);
      const buyerD = await createCustomer(shopNd.businessId, "en");
      const draft = await seedDraft({
        shop: shopNd,
        customerId: buyerD.id,
        variantId: teaNd.variantId,
        pricePence: teaNd.pricePence,
        stale: true,
      });
      const outcome = await createDraftOrderFromParse({
        businessId: shopNd.businessId,
        customerId: buyerD.id,
        customerPhoneE164: buyerD.phone,
        threadId: draft.threadId,
        parseResult: orderParse(teaNd, 2),
        supabase: admin,
      });
      const body = await expectedBody({
        shop: shopNd,
        lang: "en",
        quantity: 2,
        pricePence: teaNd.pricePence,
        nextDay: true,
      });
      const day = draftWeekdayName(draft.createdAt, "en");
      const welcome = t("draft.welcome_back_line", "en", { day });
      const actual =
        outcome.action === "draft_updated" || outcome.action === "draft_created"
          ? outcome.confirmationMessage
          : "";
      check(
        "d. stale next-day delivery message gets welcome-back line",
        actual === `${welcome}\n\n${body}` &&
          /Reply with the number of your choice/.test(actual),
        JSON.stringify({ actual, welcome, body, day }),
      );
    }

    // e. seller messages never contain the line
    {
      const seller = await sellerTexts(shop);
      const shopNd = shops.find((s) => s.slug.endsWith("-nd"));
      const sellerNd = shopNd ? await sellerTexts(shopNd) : [];
      const all = [...seller, ...sellerNd];
      check(
        "e. seller messages never contain the welcome-back line",
        all.every(
          (text) =>
            !/Welcome back, here's your order from/.test(text) &&
            !/Bon retour, voici votre commande de/.test(text),
        ),
        JSON.stringify({ seller, sellerNd, sellerCustomer }),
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

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nNUMBERS: ${passed} passed / ${failed} failed / 0 skipped`);
  console.log(`elapsed_ms=${Date.now() - started}`);
  if (failed) process.exit(1);
}

await main();
