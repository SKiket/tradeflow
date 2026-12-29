/**
 * Collect-in-person payment copy + Ready for collection.
 * Throwaway ZZ-TEST-READY-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only. Stripe untouched.
 * Column-dependent cases skip cleanly until the migration is applied.
 *
 *   npx --yes tsx scripts/verify-ready-for-collection.mts
 */
import "./lib/templates-enabled.mts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { t } from "../src/lib/i18n/index.ts";
import { getTemplateDefinition } from "../src/lib/channels/templates/registry.ts";
import { isMissingColumnError } from "../src/lib/orders/delivery-options.ts";
import { markReadyForCollection } from "../src/lib/orders/dispatch-order.ts";
import { fulfilPaidOrder } from "../src/lib/orders/fulfil-order.ts";
import { canShowReadyForCollectionButton } from "../src/lib/orders/ready-for-collection.ts";
import { trackingUrl } from "../src/lib/storefront/url.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { loadTrackingToken } from "../src/lib/tracking/token.ts";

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
const NAME = `ZZ-TEST-READY-${tag}`;
const suiteStarted = Date.now();

type Shop = {
  userId: string;
  email: string;
  businessId: string;
  slug: string;
};

const results: Array<{
  caseId: string;
  ok: boolean;
  name: string;
  detail: string;
}> = [];
const skipped: Array<{ caseId: string; name: string; reason: string }> = [];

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

async function withCap<T>(
  caseId: string,
  name: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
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
      if (Date.now() - suiteStarted >= SUITE_MS) {
        throw new Error("suite exceeded 5 minutes");
      }
      return undefined;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let fakePhoneSeq = 850;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

async function columnReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("ready_for_collection_at")
    .limit(1);
  if (!error) return true;
  if (isMissingColumnError(error.message, "ready_for_collection_at")) {
    return false;
  }
  throw error;
}

async function createShop(
  suffix: string,
  opts: { whatsapp?: string | null; sellerWhatsapp?: string | null } = {},
): Promise<Shop> {
  const slug = `zz-test-ready-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-ready-${tag}-${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzReady-${tag}!aA1`,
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
      stripe_charges_enabled: false,
      whatsapp_phone_e164:
        opts.whatsapp === undefined ? fakePhone() : opts.whatsapp,
      seller_whatsapp_phone_e164:
        opts.sellerWhatsapp === undefined ? fakePhone() : opts.sellerWhatsapp,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    email,
    businessId: business.id as string,
    slug: business.slug as string,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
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
  await admin.from("message_templates").delete().eq("business_id", shop.businessId);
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

async function createCustomer(
  businessId: string,
  lang: "en" | "fr",
  lastMessageAt?: string,
) {
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: `ZZ-TEST-READY ${tag}`,
      preferred_language: lang,
      last_customer_message_at: lastMessageAt ?? new Date().toISOString(),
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
      name: "Ready Tea",
      price_pence: 500,
      active: true,
    })
    .select("id")
    .single();
  if (error) throw error;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      business_id: businessId,
      product_id: product.id,
      label: "Default",
      stock_quantity: 20,
      reserved_quantity: 1,
      track_inventory: true,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return { productId: product.id as string, variantId: variant.id as string };
}

async function createOrder(params: {
  shop: Shop;
  customerId: string;
  variantId: string;
  status: string;
  deliveryMethod: "collect" | "delivery";
  totalPence?: number;
}) {
  const totalPence = params.totalPence ?? 500;
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: params.shop.businessId,
      customer_id: params.customerId,
      thread_id: randomUUID(),
      channel: "whatsapp",
      status: params.status,
      total_pence: totalPence,
      order_ref: `TF-RD${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: params.deliveryMethod,
      delivery_fee_pence: params.deliveryMethod === "delivery" ? 350 : 0,
    })
    .select("id, order_ref, status, delivery_method, total_pence")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: params.shop.businessId,
    product_variant_id: params.variantId,
    quantity: 1,
    unit_price_pence: totalPence,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function lastOutbound(customerId: string, orderRef: string) {
  const { data } = await admin
    .from("messages")
    .select("id, normalised_text, raw_payload, created_at")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(20);
  return (data ?? []).filter((row) =>
    String(row.normalised_text ?? "").includes(orderRef),
  );
}

async function signInClient(email: string): Promise<SupabaseClient> {
  const { data: linkData, error: linkError } =
    await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });
  if (linkError) throw linkError;
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error: verifyError } = await client.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: "email",
  });
  if (verifyError) throw verifyError;
  return client;
}

async function main() {
  const shops: Shop[] = [];
  try {
    const hasColumn = await columnReady();
    const shop = await createShop("a");
    shops.push(shop);
    const product = await createProduct(shop.businessId);
    const enBuyer = await createCustomer(shop.businessId, "en");
    const frBuyer = await createCustomer(shop.businessId, "fr");

    await withCap("a", "collect payment message EN", async () => {
      const order = await createOrder({
        shop,
        customerId: enBuyer.id,
        variantId: product.variantId,
        status: "AWAITING_PAYMENT",
        deliveryMethod: "collect",
      });
      const outcome = await fulfilPaidOrder(admin, order.id as string);
      const msgs = await lastOutbound(enBuyer.id, order.order_ref as string);
      const text = String(msgs[0]?.normalised_text ?? "");
      check(
        "a",
        "collect payment message EN",
        outcome.action === "fulfilled" &&
          text.includes("ready to collect") &&
          !/dispatch/i.test(text),
        text.replace(/\n/g, " | "),
      );
    });

    await withCap("b", "collect payment message FR", async () => {
      const order = await createOrder({
        shop,
        customerId: frBuyer.id,
        variantId: product.variantId,
        status: "AWAITING_PAYMENT",
        deliveryMethod: "collect",
      });
      const outcome = await fulfilPaidOrder(admin, order.id as string);
      const msgs = await lastOutbound(frBuyer.id, order.order_ref as string);
      const text = String(msgs[0]?.normalised_text ?? "");
      check(
        "b",
        "collect payment message FR",
        outcome.action === "fulfilled" &&
          /prête à retirer|prete a retirer/i.test(text) &&
          !/expédition|expedition/i.test(text),
        text.replace(/\n/g, " | "),
      );
    });

    await withCap("c", "delivery payment message unchanged", async () => {
      const order = await createOrder({
        shop,
        customerId: enBuyer.id,
        variantId: product.variantId,
        status: "AWAITING_PAYMENT",
        deliveryMethod: "delivery",
      });
      const outcome = await fulfilPaidOrder(admin, order.id as string);
      const msgs = await lastOutbound(enBuyer.id, order.order_ref as string);
      const text = String(msgs[0]?.normalised_text ?? "");
      const expected = t("fulfil.payment_received", "en", {
        orderRef: order.order_ref as string,
        items: formatPence(order.total_pence as number),
        delivery: formatPence(350),
        paid: formatPence((order.total_pence as number) + 350),
        url: trackingUrl(
          order.order_ref as string,
          await loadTrackingToken(admin, order.id as string),
        ),
      });
      check(
        "c",
        "delivery payment message unchanged",
        outcome.action === "fulfilled" && text === expected,
        text === expected ? "byte-identical" : `got=${text} expected=${expected}`,
      );
    });

    await withCap("d", "seller alert unchanged", async () => {
      const collectOrder = await createOrder({
        shop,
        customerId: enBuyer.id,
        variantId: product.variantId,
        status: "AWAITING_PAYMENT",
        deliveryMethod: "collect",
      });
      const deliveryOrder = await createOrder({
        shop,
        customerId: enBuyer.id,
        variantId: product.variantId,
        status: "AWAITING_PAYMENT",
        deliveryMethod: "delivery",
      });
      await fulfilPaidOrder(admin, collectOrder.id as string);
      await fulfilPaidOrder(admin, deliveryOrder.id as string);
      const { data: sellerMsgs } = await admin
        .from("messages")
        .select("normalised_text, raw_payload")
        .eq("business_id", shop.businessId)
        .eq("direction", "outbound")
        .order("created_at", { ascending: false })
        .limit(30);
      const collectAlert = (sellerMsgs ?? []).find((row) =>
        String(row.normalised_text ?? "").includes(
          `New paid order ${collectOrder.order_ref}`,
        ),
      );
      const deliveryAlert = (sellerMsgs ?? []).find((row) =>
        String(row.normalised_text ?? "").includes(
          `New paid order ${deliveryOrder.order_ref}`,
        ),
      );
      const collectPayload = collectAlert?.raw_payload as
        | { template?: { key?: string }; template_key?: string }
        | null;
      const deliveryPayload = deliveryAlert?.raw_payload as
        | { template?: { key?: string }; template_key?: string }
        | null;
      const collectKey =
        collectPayload?.template?.key ?? collectPayload?.template_key ?? "";
      const deliveryKey =
        deliveryPayload?.template?.key ?? deliveryPayload?.template_key ?? "";
      check(
        "d",
        "seller alert unchanged",
        Boolean(collectAlert) &&
          Boolean(deliveryAlert) &&
          String(collectAlert?.normalised_text ?? "").startsWith(
            `New paid order ${collectOrder.order_ref}!`,
          ) &&
          String(deliveryAlert?.normalised_text ?? "").startsWith(
            `New paid order ${deliveryOrder.order_ref}!`,
          ) &&
          (collectKey === "" || collectKey === "seller_new_order") &&
          (deliveryKey === "" || deliveryKey === "seller_new_order"),
        `collect=${collectKey || "freeform"} delivery=${deliveryKey || "freeform"}`,
      );
    });

    const skipColumn = "migration 20261227130000_ready_for_collection not applied";

    if (!hasColumn) {
      skip("e", "ready action on PAID collect order", skipColumn);
      skip("f", "second press is a no-op", skipColumn);
      skip("g", "delivery and unpaid collect rejected", skipColumn);
      skip("h", "other shop seller cannot trigger", skipColumn);
      skip("i", "send failure leaves timestamp null", skipColumn);
      skip("j", "outside 24h send carries template key", skipColumn);
    } else {
      await withCap("e", "ready action on PAID collect order", async () => {
        const buyer = await createCustomer(shop.businessId, "fr");
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
        });
        const outcome = await markReadyForCollection(admin, order.id as string);
        const { data: after } = await admin
          .from("orders")
          .select("status, ready_for_collection_at")
          .eq("id", order.id)
          .single();
        const msgs = await lastOutbound(buyer.id, order.order_ref as string);
        const text = String(msgs[0]?.normalised_text ?? "");
        check(
          "e",
          "ready action on PAID collect order",
          outcome.action === "ready" &&
            after?.status === "PAID" &&
            Boolean(after?.ready_for_collection_at) &&
            msgs.length === 1 &&
            text.includes("prête à retirer") &&
            text.includes(order.order_ref as string) &&
            !/\+44|address|adresse/i.test(text),
          text,
        );
      });

      await withCap("f", "second press is a no-op", async () => {
        const buyer = await createCustomer(shop.businessId, "en");
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
        });
        const first = await markReadyForCollection(admin, order.id as string);
        const second = await markReadyForCollection(admin, order.id as string);
        const msgs = await lastOutbound(buyer.id, order.order_ref as string);
        check(
          "f",
          "second press is a no-op",
          first.action === "ready" &&
            second.action === "already_ready" &&
            msgs.length === 1,
          `first=${first.action} second=${second.action} msgs=${msgs.length}`,
        );
      });

      await withCap("g", "delivery and unpaid collect rejected", async () => {
        const buyer = await createCustomer(shop.businessId, "en");
        const delivery = await createOrder({
          shop,
          customerId: buyer.id,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "delivery",
        });
        const unpaid = await createOrder({
          shop,
          customerId: buyer.id,
          variantId: product.variantId,
          status: "AWAITING_PAYMENT",
          deliveryMethod: "collect",
        });
        const deliveryOut = await markReadyForCollection(
          admin,
          delivery.id as string,
        );
        const unpaidOut = await markReadyForCollection(
          admin,
          unpaid.id as string,
        );
        check(
          "g",
          "delivery and unpaid collect rejected",
          deliveryOut.action === "not_collect_order" &&
            unpaidOut.action === "invalid_status",
          `delivery=${deliveryOut.action} unpaid=${unpaidOut.action}`,
        );
      });

      await withCap("h", "other shop seller cannot trigger", async () => {
        const shopB = await createShop("b");
        shops.push(shopB);
        const buyer = await createCustomer(shop.businessId, "en");
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
        });
        const other = await signInClient(shopB.email);
        let blocked = false;
        let detail = "";
        try {
          await markReadyForCollection(other, order.id as string);
        } catch (err) {
          detail = err instanceof Error ? err.message : String(err);
          blocked = detail === "ORDER_NOT_FOUND";
        }
        const { data: after } = await admin
          .from("orders")
          .select("ready_for_collection_at")
          .eq("id", order.id)
          .single();
        check(
          "h",
          "other shop seller cannot trigger",
          blocked && !after?.ready_for_collection_at,
          detail || "no throw",
        );
      });

      await withCap("i", "send failure leaves timestamp null", async () => {
        const failShop = await createShop("fail", { whatsapp: null });
        shops.push(failShop);
        const failProduct = await createProduct(failShop.businessId);
        const buyer = await createCustomer(failShop.businessId, "en");
        const order = await createOrder({
          shop: failShop,
          customerId: buyer.id,
          variantId: failProduct.variantId,
          status: "PAID",
          deliveryMethod: "collect",
        });
        let errorText = "";
        try {
          await markReadyForCollection(admin, order.id as string);
        } catch (err) {
          errorText = err instanceof Error ? err.message : String(err);
        }
        const { data: after } = await admin
          .from("orders")
          .select("ready_for_collection_at, status")
          .eq("id", order.id)
          .single();
        check(
          "i",
          "send failure leaves timestamp null",
          Boolean(errorText) &&
            !after?.ready_for_collection_at &&
            after?.status === "PAID",
          errorText,
        );
      });

      await withCap("j", "outside 24h send carries template key", async () => {
        const prevTemplates = process.env.TEMPLATES_ENABLED;
        process.env.TEMPLATES_ENABLED = "true";
        try {
          const buyer = await createCustomer(
            shop.businessId,
            "en",
            new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
          );
          const { error: tplErr } = await admin.from("message_templates").insert({
            template_key: "order_ready_for_collection",
            language: "en",
            body: "Good news, your order {{1}} is ready to collect. Reply here to arrange a time.",
            variable_names: ["orderRef"],
            category: "utility",
            twilio_content_sid: "HXzzreadycollect0001",
            meta_status: "approved",
            business_id: shop.businessId,
          });
          if (tplErr) throw tplErr;
          const order = await createOrder({
            shop,
            customerId: buyer.id,
            variantId: product.variantId,
            status: "PAID",
            deliveryMethod: "collect",
          });
          const outcome = await markReadyForCollection(
            admin,
            order.id as string,
          );
          const msgs = await lastOutbound(buyer.id, order.order_ref as string);
          const payload = msgs[0]?.raw_payload as
            | {
                template?: { key?: string };
                template_key?: string;
              }
            | null;
          const key = payload?.template?.key ?? payload?.template_key ?? "";
          check(
            "j",
            "outside 24h send carries template key",
            outcome.action === "ready" && key === "order_ready_for_collection",
            `key=${key} action=${outcome.action}`,
          );
        } finally {
          if (prevTemplates === undefined) delete process.env.TEMPLATES_ENABLED;
          else process.env.TEMPLATES_ENABLED = prevTemplates;
        }
      });
    }

    await withCap("k", "button visibility logic", async () => {
      const shown = canShowReadyForCollectionButton({
        status: "PAID",
        deliveryMethod: "collect",
        readyForCollectionAt: null,
        columnAvailable: true,
      });
      const hiddenDelivery = canShowReadyForCollectionButton({
        status: "PAID",
        deliveryMethod: "delivery",
        readyForCollectionAt: null,
        columnAvailable: true,
      });
      const hiddenUnpaid = canShowReadyForCollectionButton({
        status: "AWAITING_PAYMENT",
        deliveryMethod: "collect",
        readyForCollectionAt: null,
        columnAvailable: true,
      });
      const hiddenSent = canShowReadyForCollectionButton({
        status: "PAID",
        deliveryMethod: "collect",
        readyForCollectionAt: new Date().toISOString(),
        columnAvailable: true,
      });
      const hiddenMissing = canShowReadyForCollectionButton({
        status: "PAID",
        deliveryMethod: "collect",
        readyForCollectionAt: null,
        columnAvailable: false,
      });
      check(
        "k",
        "button visibility logic",
        shown &&
          !hiddenDelivery &&
          !hiddenUnpaid &&
          !hiddenSent &&
          !hiddenMissing,
        JSON.stringify({
          shown,
          hiddenDelivery,
          hiddenUnpaid,
          hiddenSent,
          hiddenMissing,
        }),
      );
    });

    await withCap("l", "registry bodies and variables", async () => {
      const def = getTemplateDefinition("order_ready_for_collection");
      const vars = def?.variables ?? [];
      const en = def?.bodies.en ?? "";
      const fr = def?.bodies.fr ?? "";
      const placeholders = `${en} ${fr}`.match(/\{\{\d+\}\}/g) ?? [];
      check(
        "l",
        "registry bodies and variables",
        Boolean(def) &&
          def?.category === "utility" &&
          vars.length === 1 &&
          vars[0]?.name === "orderRef" &&
          en.includes("{{1}}") &&
          fr.includes("{{1}}") &&
          !en.includes("{{2}}") &&
          !fr.includes("{{2}}") &&
          placeholders.every((token) => token === "{{1}}") &&
          en.includes("ready to collect") &&
          fr.includes("prête à retirer"),
        JSON.stringify({ vars: vars.length, en, fr }),
      );
    });
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((error) => {
        fail(
          "cleanup",
          "delete shop",
          error instanceof Error ? error.message : String(error),
        );
      });
    }
    const { data: leftover } = await admin
      .from("businesses")
      .select("id, slug")
      .like("slug", `zz-test-ready-${tag}%`);
    const { data: pilot } = await admin
      .from("businesses")
      .select("id, slug")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    console.log(
      `cleanup leftover=${(leftover ?? []).map((row) => row.slug).join(",") || "none"} pilot=${pilot?.slug ?? "MISSING"}`,
    );
    if ((leftover ?? []).length) {
      fail("cleanup", "leftover throwaway shop");
    }
    if (pilot?.slug !== PILOT_SLUG) {
      fail("cleanup", "pilot shop missing");
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log("");
  for (const caseId of [
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
    "g",
    "h",
    "i",
    "j",
    "k",
    "l",
  ]) {
    const p = results.filter((r) => r.caseId === caseId && r.ok).length;
    const f = results.filter((r) => r.caseId === caseId && !r.ok).length;
    const s = skipped.filter((r) => r.caseId === caseId).length;
    console.log(`CASE ${caseId}: passed=${p} failed=${f} skipped=${s}`);
  }
  console.log(
    `TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
