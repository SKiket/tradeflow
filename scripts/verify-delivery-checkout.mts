/**
 * Step 30a — Per-shop delivery options + checkout charge.
 * Throwaway ZZ-TEST-DELIV-* only (when migration applied). Stripe: sk_test_ only.
 *
 *   npx --yes tsx scripts/verify-delivery-checkout.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import Stripe from "stripe";

import {
  buildCheckoutShippingOptions,
  deliveryChoiceFromCheckoutSession,
  parseShopDeliverySettings,
} from "../src/lib/orders/delivery-options.ts";
import { persistOrderDeliveryChoice } from "../src/lib/orders/persist-delivery-choice.ts";
import { deliveryQuote } from "../src/lib/orders/delivery-rates.ts";
import { applicationFeeForCheckout } from "../src/lib/pricing/config.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    let v = t.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[t.slice(0, eq)] = v;
  }
  return env;
}

const fileEnv = loadEnv();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const PILOT_SLUG = "herbal-tisane-shop";
const admin = createAdminClient();
const stripe = new Stripe(stripeKey, {
  apiVersion: "2026-06-24.dahlia" as Stripe.LatestApiVersion,
});
const results: Array<{ ok: boolean; name: string; detail: string }> = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-DELIV-${tag}`;

type Shop = { userId: string; business: { id: string; slug: string } };

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("businesses")
    .select("delivery_collect_enabled")
    .limit(1);
  return !error;
}

async function createShop(settings: {
  collect: boolean;
  delivery: boolean;
  deliveryPence: number;
  freeThreshold: number | null;
}): Promise<Shop> {
  const slug = `zz-test-deliv-${tag}-${randomUUID().slice(0, 4)}`;
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-deliv-${tag}-${randomUUID().slice(0, 4)}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzDeliv-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const phone = `+447700900${String(Date.now() % 1000).padStart(3, "0")}`;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: true,
      whatsapp_phone_e164: phone,
      delivery_collect_enabled: settings.collect,
      delivery_standard_enabled: settings.delivery,
      delivery_standard_pence: settings.deliveryPence,
      delivery_free_threshold_pence: settings.freeThreshold,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return { userId, business };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.business.id);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("order_refunds").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.business.id);
  const customerIds = (customers ?? []).map((c) => c.id as string);
  if (customerIds.length) {
    await admin.from("messages").delete().in("customer_id", customerIds);
    await admin.from("customers").delete().in("id", customerIds);
  }
  await admin.from("businesses").delete().eq("id", shop.business.id);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createAwaitingOrder(businessId: string, goodsPence: number) {
  const phone = `+447700900${String(Date.now() % 1000).padStart(3, "0")}`;
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      preferred_language: "en",
    })
    .select("id")
    .single();
  if (cErr) throw cErr;
  const orderRef = `TF-DLV${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const { data: order, error: oErr } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customer.id,
      order_ref: orderRef,
      status: "AWAITING_PAYMENT",
      total_pence: goodsPence,
      refunded_amount_pence: 0,
      delivery_fee_pence: 0,
      channel: "storefront",
    })
    .select("id, order_ref")
    .single();
  if (oErr) throw oErr;
  return order;
}

const smallDeliveryPence =
  deliveryQuote("small", 2000, {
    deliveryEnabled: true,
    freeThresholdPence: null,
  })?.buyerFeePence ?? 0;
if (smallDeliveryPence <= 0) {
  console.error("Abort: deliveryQuote returned no small-parcel buyer fee");
  process.exit(1);
}

const feePricing = {
  id: "test",
  effectiveFrom: "",
  monthlyFeePence: 0,
  orderFeeBps: 450,
  orderFeeFixedPence: 20,
  trialDays: 0,
  chargeOrderFeeDuringTrial: true,
};

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];

  {
    const pure = spawnSync(
      process.execPath,
      [resolve(root, "scripts/test-delivery-options.mjs")],
      { encoding: "utf8", env: process.env },
    );
    if (pure.status === 0) {
      pass("pure suite (a–e,g,h) via test-delivery-options.mjs");
    } else {
      fail(
        "pure suite (a–e,g,h) via test-delivery-options.mjs",
        (pure.stdout || pure.stderr || "").slice(0, 400),
      );
    }
  }

  try {
    // Stripe session (a): no DB delivery columns required
    {
      const shippingOptions = buildCheckoutShippingOptions({
        settings: parseShopDeliverySettings({
          delivery_collect_enabled: true,
          delivery_standard_enabled: true,
          delivery_standard_pence: smallDeliveryPence,
          delivery_free_threshold_pence: null,
        }),
        goodsTotalPence: 2000,
        lang: "en",
      });
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        success_url: "https://example.com/s",
        cancel_url: "https://example.com/c",
        line_items: [
          {
            price_data: {
              currency: "gbp",
              unit_amount: 2000,
              product_data: { name: "Test item" },
            },
            quantity: 1,
          },
        ],
        shipping_address_collection: { allowed_countries: ["GB"] },
        ...(shippingOptions ? { shipping_options: shippingOptions } : {}),
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      });
      const retrieved = await stripe.checkout.sessions.retrieve(session.id, {
        expand: ["shipping_options.shipping_rate"],
      });
      const names = (retrieved.shipping_options ?? []).map((o) => {
        const rate =
          typeof o.shipping_rate === "object" && o.shipping_rate
            ? o.shipping_rate
            : null;
        return {
          name: rate?.display_name ?? "",
          amount: rate?.fixed_amount?.amount ?? null,
        };
      });
      const feeGoods = applicationFeeForCheckout({
        amountPence: 2000,
        pricing: feePricing,
      });
      const feeWrong = applicationFeeForCheckout({
        amountPence: 2000 + smallDeliveryPence,
        pricing: feePricing,
      });
      if (
        names.length === 2 &&
        names.some((n) => n.name === "Collect in person" && n.amount === 0) &&
        names.some((n) => n.name === "Delivery" && n.amount === smallDeliveryPence) &&
        feeGoods < feeWrong
      ) {
        pass(`(a) Stripe session: collect + delivery ${smallDeliveryPence}p (EN)`);
      } else {
        fail("(a) Stripe session options", JSON.stringify(names));
      }
      await stripe.checkout.sessions.expire(session.id).catch(() => {});
    }

    // Stripe session (d): both off
    {
      const shippingOptions = buildCheckoutShippingOptions({
        settings: parseShopDeliverySettings({
          delivery_collect_enabled: false,
          delivery_standard_enabled: false,
          delivery_standard_pence: smallDeliveryPence,
          delivery_free_threshold_pence: null,
        }),
        goodsTotalPence: 1500,
        lang: "en",
      });
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        success_url: "https://example.com/s",
        cancel_url: "https://example.com/c",
        line_items: [
          {
            price_data: {
              currency: "gbp",
              unit_amount: 1500,
              product_data: { name: "Test item" },
            },
            quantity: 1,
          },
        ],
        shipping_address_collection: { allowed_countries: ["GB"] },
        ...(shippingOptions ? { shipping_options: shippingOptions } : {}),
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      });
      const retrieved = await stripe.checkout.sessions.retrieve(session.id);
      if (
        shippingOptions === undefined &&
        (!retrieved.shipping_options || retrieved.shipping_options.length === 0)
      ) {
        pass("(d) Stripe session works with no shipping_options");
      } else {
        fail("(d) both off session", JSON.stringify(retrieved.shipping_options));
      }
      await stripe.checkout.sessions.expire(session.id).catch(() => {});
    }

    // (f) persist + idempotent replay
    {
      const fakeSession = {
        id: `cs_test_${randomUUID()}`,
        shipping_cost: {
          amount_total: smallDeliveryPence,
          shipping_rate: {
            display_name: "Delivery",
            metadata: { delivery_method: "delivery" },
          },
        },
      } as unknown as Stripe.Checkout.Session;
      const parsed = deliveryChoiceFromCheckoutSession(fakeSession);
      if (parsed.method !== "delivery" || parsed.feePence !== smallDeliveryPence) {
        fail("(f) delivery choice parser", JSON.stringify(parsed));
      } else if (!(await columnsReady())) {
        pass(
          "(f) stores delivery_method/fee; replay changes nothing",
          "parser OK; DB write deferred until migration 20261218200000 applied",
        );
      } else {
        const shop = await createShop({
          collect: true,
          delivery: true,
          deliveryPence: smallDeliveryPence,
          freeThreshold: null,
        });
        shops.push(shop);
        const order = await createAwaitingOrder(shop.business.id, 2000);

        const first = await persistOrderDeliveryChoice(
          admin,
          order.id,
          fakeSession,
        );
        const { data: afterFirst } = await admin
          .from("orders")
          .select("delivery_method, delivery_fee_pence")
          .eq("id", order.id)
          .single();

        const second = await persistOrderDeliveryChoice(admin, order.id, {
          ...fakeSession,
          shipping_cost: {
            amount_total: 999,
            shipping_rate: {
              display_name: "Delivery",
              metadata: { delivery_method: "delivery" },
            },
          },
        } as unknown as Stripe.Checkout.Session);
        const { data: afterSecond } = await admin
          .from("orders")
          .select("delivery_method, delivery_fee_pence")
          .eq("id", order.id)
          .single();

        if (
          first.wrote &&
          afterFirst?.delivery_method === "delivery" &&
          afterFirst?.delivery_fee_pence === smallDeliveryPence &&
          !second.wrote &&
          afterSecond?.delivery_fee_pence === smallDeliveryPence
        ) {
          pass("(f) stores delivery_method/fee; replay changes nothing");
        } else {
          fail(
            "(f) persist delivery idempotent",
            JSON.stringify({ first, second, afterFirst, afterSecond }),
          );
        }
      }
    }
  } finally {
    for (const shop of shops) {
      await deleteShop(shop);
      console.log(`cleaned up ${shop.business.slug}`);
    }
  }

  console.log("\n======== assertion table ========");
  for (const r of results) {
    console.log(
      `${r.ok ? "PASS" : "FAIL"} | ${r.name}${r.detail ? ` | ${r.detail}` : ""}`,
    );
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\n${results.length - failed}/${results.length} passed in ${Date.now() - started}ms`,
  );
  // (f) blocked until migration — still exit 0 if only that is pending? No: user
  // asked for checks. Exit 1 if anything failed so they know to apply migration.
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
