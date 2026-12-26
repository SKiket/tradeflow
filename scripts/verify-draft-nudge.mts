/**
 * Quiet-draft WhatsApp nudge after 4h, inside the free window.
 * Throwaway ZZ-TEST-NUDGE-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 * Calls nudgeQuietDrafts with businessId + injected now. Never runPaymentChase.
 *
 *   npx --yes tsx scripts/verify-draft-nudge.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { t } from "../src/lib/i18n/index.ts";
import {
  formatDraftItemLines,
  formatDraftPence,
} from "../src/lib/orders/create-draft-order.ts";
import { nudgeQuietDrafts } from "../src/lib/orders/draft-lifecycle.ts";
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
const NAME = `ZZ-TEST-NUDGE-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  sellerPhone: string;
  whatsappPhone: string;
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

let fakePhoneSeq = 750;
function fakePhone(): string {
  fakePhoneSeq += 1;
  const n = fakePhoneSeq;
  if (n < 0 || n > 999) throw new Error("fake phone out of reserved range");
  return `+447700900${String(n).padStart(3, "0")}`;
}

function londonParts(at: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function londonLocalToUtc(ymd: string, hms: string): Date {
  let utc = Date.parse(`${ymd}T${hms}Z`);
  for (let i = 0; i < 4; i += 1) {
    const shown = londonParts(new Date(utc));
    const shownAsUtc = Date.parse(
      `${shown.year}-${shown.month}-${shown.day}T${shown.hour}:${shown.minute}:${shown.second}Z`,
    );
    const wantedAsUtc = Date.parse(`${ymd}T${hms}Z`);
    const delta = wantedAsUtc - shownAsUtc;
    if (delta === 0) break;
    utc += delta;
  }
  return new Date(utc);
}

function hoursBefore(now: Date, hours: number): Date {
  return new Date(now.getTime() - hours * 60 * 60 * 1000);
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("draft_nudge_sent_at, draft_nudge_attempts")
    .limit(1);
  return !error;
}

async function createShop(suffix = ""): Promise<Shop> {
  const slug = `zz-test-nudge-${tag}${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-nudge-${tag}${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzNudge-${tag}!aA1`,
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
  await admin.from("analytics_cache").delete().eq("business_id", shop.businessId);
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
      name: `ZZ-TEST-NUDGE ${tag}`,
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
      name: "Nudge Tea",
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

async function seedQuietDraft(params: {
  shop: Shop;
  customerId: string;
  variantId: string;
  pricePence: number;
  inboundAt: Date;
  stalePromptAt?: string | null;
}) {
  const threadId = randomUUID();
  const stamp = params.inboundAt.toISOString();
  const insert: Record<string, unknown> = {
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    thread_id: threadId,
    channel: "whatsapp",
    status: "PENDING_CONFIRMATION",
    total_pence: params.pricePence,
    order_ref: `TF-NU${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    delivery_method: "collect",
    created_at: stamp,
    updated_at: stamp,
  };
  if (params.stalePromptAt) insert.stale_prompt_at = params.stalePromptAt;
  const { data: order, error } = await admin
    .from("orders")
    .insert(insert)
    .select("id, thread_id")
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
  const { error: msgErr } = await admin.from("messages").insert({
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    channel: "whatsapp",
    direction: "inbound",
    normalised_text: "1 Nudge Tea",
    thread_id: threadId,
    created_at: stamp,
    raw_payload: { provider: "twilio", dry_run: true },
  });
  if (msgErr) throw msgErr;
  await admin
    .from("customers")
    .update({ last_customer_message_at: stamp })
    .eq("id", params.customerId);
  return { id: order.id as string, threadId };
}

async function loadOrder(id: string) {
  const { data, error } = await admin
    .from("orders")
    .select("id, status, draft_nudge_sent_at, draft_nudge_attempts")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data;
}

async function lastBuyerText(customerId: string): Promise<string> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .eq("delivery_audience", "buyer")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return String(data?.normalised_text ?? "");
}

async function sellerTexts(shop: Shop): Promise<string[]> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("business_id", shop.businessId)
    .eq("delivery_audience", "seller");
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

function expectedNudge(lang: string) {
  return t("draft.nudge", lang, {
    items: formatDraftItemLines([
      {
        productName: "Nudge Tea",
        variantLabel: "Default",
        quantity: 1,
        unitPricePence: 1000,
      },
    ]),
    goods: formatDraftPence(1000),
  });
}

const CASE_NAMES = [
  "a. last inbound 3h ago -> no nudge",
  "b. last inbound 5h ago at 14:00 London -> EN nudge",
  "c. French buyer -> French nudge",
  "d. second run -> no second nudge",
  "e. last inbound 21h ago -> no nudge",
  "f. 22:00 no nudge; 09:30 next morning nudge",
  "g. stale_prompt_at set -> no nudge",
  "h. send failure increments attempts, stops after 3",
  "i. scoped nudge leaves another shop alone",
  "j. nothing sent to the seller",
  "k. inbound 1h ago -> no nudge",
];

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];

  try {
    if (!(await columnsReady())) {
      for (const name of CASE_NAMES) {
        skip(name, "draft_nudge_sent_at / draft_nudge_attempts not applied yet");
      }
      return;
    }

    const shop = await createShop();
    shops.push(shop);
    const tea = await createProduct(shop.businessId);
    const at1400 = londonLocalToUtc("2026-12-26", "14:00:00");

    // a
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 3),
      });
      const counts = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const after = await loadOrder(draft.id);
      check(
        CASE_NAMES[0],
        counts.sent === 0 &&
          after.draft_nudge_sent_at == null &&
          after.status === "PENDING_CONFIRMATION",
        JSON.stringify({ counts, after }),
      );
    }

    // b
    let buyerB: { id: string; phone: string } | null = null;
    {
      buyerB = await createCustomer(shop.businessId, "en");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyerB.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
      });
      const counts = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const after = await loadOrder(draft.id);
      const text = await lastBuyerText(buyerB.id);
      const expected = expectedNudge("en");
      check(
        CASE_NAMES[1],
        counts.sent === 1 &&
          Boolean(after.draft_nudge_sent_at) &&
          text === expected &&
          text.includes("Nudge Tea"),
        JSON.stringify({ counts, after, text, expected }),
      );
    }

    // c
    {
      const buyer = await createCustomer(shop.businessId, "fr");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
      });
      const counts = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const after = await loadOrder(draft.id);
      const text = await lastBuyerText(buyer.id);
      const expected = expectedNudge("fr");
      check(
        CASE_NAMES[2],
        counts.sent === 1 &&
          Boolean(after.draft_nudge_sent_at) &&
          text === expected &&
          text.includes("Bonjour, petit suivi"),
        JSON.stringify({ counts, after, text, expected }),
      );
    }

    // d
    {
      if (!buyerB) {
        fail(CASE_NAMES[3], "case b did not set up");
      } else {
        const before = await lastBuyerText(buyerB.id);
        const counts = await nudgeQuietDrafts(admin, {
          businessId: shop.businessId,
          now: at1400,
        });
        const afterText = await lastBuyerText(buyerB.id);
        check(
          CASE_NAMES[3],
          counts.sent === 0 && afterText === before,
          JSON.stringify({ counts, before, afterText }),
        );
      }
    }

    // e
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 21),
      });
      const counts = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const after = await loadOrder(draft.id);
      check(
        CASE_NAMES[4],
        counts.sent === 0 && after.draft_nudge_sent_at == null,
        JSON.stringify({ counts, after }),
      );
    }

    // f
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const at2200 = londonLocalToUtc("2026-12-26", "22:00:00");
      const at0930 = londonLocalToUtc("2026-12-27", "09:30:00");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at2200, 5),
      });
      const night = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at2200,
      });
      const afterNight = await loadOrder(draft.id);
      const morning = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at0930,
      });
      const afterMorning = await loadOrder(draft.id);
      const text = await lastBuyerText(buyer.id);
      check(
        CASE_NAMES[5],
        night.sent === 0 &&
          afterNight.draft_nudge_sent_at == null &&
          morning.sent === 1 &&
          Boolean(afterMorning.draft_nudge_sent_at) &&
          text === expectedNudge("en"),
        JSON.stringify({ night, afterNight, morning, afterMorning, text }),
      );
    }

    // g
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
        stalePromptAt: at1400.toISOString(),
      });
      const counts = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const after = await loadOrder(draft.id);
      check(
        CASE_NAMES[6],
        counts.sent === 0 && after.draft_nudge_sent_at == null,
        JSON.stringify({ counts, after }),
      );
    }

    // h
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
      });
      await admin
        .from("businesses")
        .update({ whatsapp_phone_e164: null })
        .eq("id", shop.businessId);
      let threw = false;
      const runs = [];
      try {
        for (let i = 0; i < 3; i += 1) {
          runs.push(
            await nudgeQuietDrafts(admin, {
              businessId: shop.businessId,
              now: at1400,
            }),
          );
        }
      } catch {
        threw = true;
      }
      const afterThree = await loadOrder(draft.id);
      const fourth = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const afterFour = await loadOrder(draft.id);
      await admin
        .from("businesses")
        .update({ whatsapp_phone_e164: shop.whatsappPhone })
        .eq("id", shop.businessId);
      check(
        CASE_NAMES[7],
        !threw &&
          runs.every((row) => row.failed === 1 && row.sent === 0) &&
          afterThree.draft_nudge_sent_at == null &&
          Number(afterThree.draft_nudge_attempts) === 3 &&
          fourth.sent === 0 &&
          fourth.failed === 0 &&
          Number(afterFour.draft_nudge_attempts) === 3,
        JSON.stringify({ threw, runs, afterThree, fourth, afterFour }),
      );
    }

    // i
    {
      const other = await createShop("-b");
      shops.push(other);
      const otherTea = await createProduct(other.businessId);
      const buyerA = await createCustomer(shop.businessId, "en");
      const buyerB2 = await createCustomer(other.businessId, "en");
      const draftA = await seedQuietDraft({
        shop,
        customerId: buyerA.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
      });
      const draftB = await seedQuietDraft({
        shop: other,
        customerId: buyerB2.id,
        variantId: otherTea.variantId,
        pricePence: otherTea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
      });
      await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const afterA = await loadOrder(draftA.id);
      const afterB = await loadOrder(draftB.id);
      check(
        CASE_NAMES[8],
        Boolean(afterA.draft_nudge_sent_at) && afterB.draft_nudge_sent_at == null,
        JSON.stringify({ afterA, afterB }),
      );
    }

    // j
    {
      const seller = await sellerTexts(shop);
      const other = shops.find((s) => s.slug.endsWith("-b"));
      const sellerOther = other ? await sellerTexts(other) : [];
      const all = [...seller, ...sellerOther];
      check(
        CASE_NAMES[9],
        all.every(
          (text) =>
            !text.includes("just checking in") &&
            !text.includes("petit suivi"),
        ),
        JSON.stringify({ seller, sellerOther }),
      );
    }

    // k
    {
      const buyer = await createCustomer(shop.businessId, "en");
      const draft = await seedQuietDraft({
        shop,
        customerId: buyer.id,
        variantId: tea.variantId,
        pricePence: tea.pricePence,
        inboundAt: hoursBefore(at1400, 5),
      });
      const later = hoursBefore(at1400, 1).toISOString();
      const { error: msgErr } = await admin.from("messages").insert({
        business_id: shop.businessId,
        customer_id: buyer.id,
        channel: "whatsapp",
        direction: "inbound",
        normalised_text: "still thinking",
        thread_id: draft.threadId,
        created_at: later,
        raw_payload: { provider: "twilio", dry_run: true },
      });
      if (msgErr) throw msgErr;
      await admin
        .from("customers")
        .update({ last_customer_message_at: later })
        .eq("id", buyer.id);
      const counts = await nudgeQuietDrafts(admin, {
        businessId: shop.businessId,
        now: at1400,
      });
      const after = await loadOrder(draft.id);
      check(
        CASE_NAMES[10],
        counts.sent === 0 && after.draft_nudge_sent_at == null,
        JSON.stringify({ counts, after }),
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
  console.log(
    `\nNUMBERS: ${passed} passed / ${failed} failed / ${skipped} skipped`,
  );
  console.log(`elapsed_ms=${Date.now() - started}`);
  if (failed) process.exit(1);
}

await main();
