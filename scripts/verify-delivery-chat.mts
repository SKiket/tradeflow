/**
 * Step 30c — WhatsApp delivery-choice flow.
 * Throwaway ZZ-TEST-DELCHAT-* only. Never touches herbal-tisane-shop.
 * Stripe: sk_test_ only. TWILIO_DRY_RUN on.
 *
 *   npx --yes tsx scripts/verify-delivery-chat.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

import { buildDraftConfirmationText } from "../src/lib/orders/create-draft-order.ts";
import {
  detectDeliveryMethodReply,
  handleUnclearDeliveryChoice,
  recordDraftDeliveryChoice,
} from "../src/lib/orders/delivery-choice-reply.ts";
import {
  buildCheckoutShippingOptions,
  feeForDeliveryMethod,
  offersBothDeliveryOptions,
  parseShopDeliverySettings,
  type ShopDeliverySettings,
} from "../src/lib/orders/delivery-options.ts";
import { confirmDraftOrder } from "../src/lib/orders/confirm-draft-order.ts";
import { persistOrderDeliveryChoice } from "../src/lib/orders/persist-delivery-choice.ts";
import { createOrderCheckoutSession } from "../src/lib/stripe/checkout.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split(
    "\n",
  )) {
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

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-DELCHAT-${tag}`;

type Shop = {
  userId: string;
  email: string;
  business: { id: string; slug: string };
  connectAccountId: string | null;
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

const bothSettings: ShopDeliverySettings = {
  collectEnabled: true,
  deliveryEnabled: true,
  deliveryStandardPence: 350,
  freeThresholdPence: 4000,
};
const deliveryOnlySettings: ShopDeliverySettings = {
  collectEnabled: false,
  deliveryEnabled: true,
  deliveryStandardPence: 350,
  freeThresholdPence: 4000,
};
const neitherSettings: ShopDeliverySettings = {
  collectEnabled: false,
  deliveryEnabled: false,
  deliveryStandardPence: 0,
  freeThresholdPence: null,
};

const sampleLines = [
  {
    productName: "Test Tea",
    variantLabel: "100g",
    quantity: 1,
    unitPricePence: 3000,
  },
];

async function createShop(
  suffix: string,
  settings: {
    collect: boolean;
    delivery: boolean;
    deliveryPence: number;
    freeThreshold: number | null;
  },
  withConnect: boolean,
): Promise<Shop> {
  const slug = `zz-test-delchat-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-delchat-${tag}-${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzDelChat-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;

  let connectAccountId: string | null = null;
  if (withConnect) {
    // Read-only borrow of pilot Connect account id (never write to pilot).
    const { data: pilot } = await admin
      .from("businesses")
      .select("stripe_connected_account_id, stripe_charges_enabled")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    if (
      pilot?.stripe_connected_account_id &&
      pilot.stripe_charges_enabled
    ) {
      connectAccountId = pilot.stripe_connected_account_id as string;
    }
  }

  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: Boolean(connectAccountId),
      stripe_transfers_capability_active: Boolean(connectAccountId),
      stripe_connected_account_id: connectAccountId,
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
  return { userId, email, business, connectAccountId };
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

async function createCustomer(
  businessId: string,
  lang: string | null = "en",
): Promise<{ id: string; phone: string }> {
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const { data: customer, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      preferred_language: lang,
      name: `DelChat Buyer ${lang ?? "en"}`,
    })
    .select("id")
    .single();
  if (error) throw error;
  return { id: customer.id as string, phone };
}

async function createDraftOrder(
  businessId: string,
  customerId: string,
  opts: {
    totalPence: number;
    deliveryMethod?: string | null;
    deliveryFeePence?: number;
    lang?: string | null;
  },
) {
  const orderRef = `TF-DCH${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const threadId = randomUUID();
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: orderRef,
      status: "PENDING_CONFIRMATION",
      total_pence: opts.totalPence,
      refunded_amount_pence: 0,
      channel: "whatsapp",
      thread_id: threadId,
      delivery_method: opts.deliveryMethod ?? null,
      delivery_fee_pence: opts.deliveryFeePence ?? 0,
    })
    .select("id, order_ref, total_pence, delivery_method, delivery_fee_pence, thread_id")
    .single();
  if (error) throw error;
  return order;
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 1;

  try {
    // ---------- (a) draft summary text ----------
    const text30 = buildDraftConfirmationText(
      sampleLines,
      3000,
      "en",
      bothSettings,
      null,
    );
    const text45 = buildDraftConfirmationText(
      [{ ...sampleLines[0], unitPricePence: 4500 }],
      4500,
      "en",
      bothSettings,
      null,
    );
    const aOk =
      text30.includes("Goods: £30.00") &&
      text30.includes("Delivery £3.50") &&
      text30.includes("Collection in person — free") &&
      text30.includes("Reply 1 for collection (free) or 2 for delivery (£3.50)") &&
      text30.includes("Add £10.00 more for free delivery") &&
      text45.includes("Free delivery") &&
      text45.includes("Reply 1 for collection (free) or 2 for delivery (Free delivery)");
    if (aOk) {
      pass(
        "(a) Draft £30 shows breakdown + question + threshold gap; £45 shows free delivery",
      );
    } else {
      fail("(a) Draft summary text", `30:\n${text30}\n---\n45:\n${text45}`);
    }

    // Pure detect tests
    const detectCases: Array<[string, string | null]> = [
      ["1", "collect"],
      ["2", "delivery"],
      ["collect", "collect"],
      ["pick up", "collect"],
      ["livraison", "delivery"],
      ["retrait", "collect"],
      ["yes", null],
      ["maybe", null],
    ];
    let detectOk = true;
    for (const [raw, expected] of detectCases) {
      if (detectDeliveryMethodReply(raw) !== expected) {
        detectOk = false;
        fail(`detect '${raw}'`, `got ${detectDeliveryMethodReply(raw)}`);
      }
    }
    if (detectOk) pass("detectDeliveryMethodReply deterministic matches");

    // ---------- shops ----------
    const shopBoth = await createShop(
      "both",
      {
        collect: true,
        delivery: true,
        deliveryPence: 350,
        freeThreshold: 4000,
      },
      true,
    );
    shops.push(shopBoth);

    const shopDeliveryOnly = await createShop(
      "deliv",
      {
        collect: false,
        delivery: true,
        deliveryPence: 350,
        freeThreshold: 4000,
      },
      false,
    );
    shops.push(shopDeliveryOnly);

    const shopNeither = await createShop(
      "none",
      {
        collect: false,
        delivery: false,
        deliveryPence: 0,
        freeThreshold: null,
      },
      false,
    );
    shops.push(shopNeither);

    const enCustomer = await createCustomer(shopBoth.business.id, "en");
    const frCustomer = await createCustomer(shopBoth.business.id, "fr");

    // ---------- (f) single-option / neither summary ----------
    const textDelivOnly = buildDraftConfirmationText(
      sampleLines,
      3000,
      "en",
      deliveryOnlySettings,
      "delivery",
    );
    const textNeither = buildDraftConfirmationText(
      sampleLines,
      3000,
      "en",
      neitherSettings,
      null,
    );
    const fOk =
      textDelivOnly.includes("Delivery £3.50") &&
      textDelivOnly.includes("Total to pay: £33.50") &&
      !textDelivOnly.includes("Reply 1 for collection") &&
      textNeither.includes("Total: £30.00") &&
      !textNeither.includes("Delivery") &&
      !textNeither.includes("Collection");
    if (fOk) {
      pass("(f) Delivery-only shows priced line without question; neither unchanged");
    } else {
      fail("(f) single/neither summary", `deliv:\n${textDelivOnly}\n---\nneither:\n${textNeither}`);
    }

    // ---------- (d) yes before choosing → ask again; second unclear → escalate ----------
    const draftD = await createDraftOrder(shopBoth.business.id, enCustomer.id, {
      totalPence: 3000,
      deliveryMethod: null,
    });
    // Seed an initial outbound so the first unclear is not treated as a second
    await admin.from("messages").insert({
      business_id: shopBoth.business.id,
      customer_id: enCustomer.id,
      channel: "whatsapp",
      direction: "outbound",
      normalised_text: text30,
      thread_id: draftD.thread_id,
      raw_payload: { provider: "twilio", dry_run: true },
    });

    const unclear1 = await handleUnclearDeliveryChoice({
      supabase: admin,
      businessId: shopBoth.business.id,
      customerId: enCustomer.id,
      customerPhoneE164: enCustomer.phone,
      threadId: draftD.thread_id as string,
      messageText: "yes",
      orderRef: draftD.order_ref as string,
      goodsTotalPence: 3000,
      settings: bothSettings,
    });
    const unclear2 = await handleUnclearDeliveryChoice({
      supabase: admin,
      businessId: shopBoth.business.id,
      customerId: enCustomer.id,
      customerPhoneE164: enCustomer.phone,
      threadId: draftD.thread_id as string,
      messageText: "yes",
      orderRef: draftD.order_ref as string,
      goodsTotalPence: 3000,
      settings: bothSettings,
    });
    const { data: stillPending } = await admin
      .from("orders")
      .select("status")
      .eq("id", draftD.id)
      .single();
    const dOk =
      unclear1.action === "choice_ask_again" &&
      unclear2.action === "choice_escalated" &&
      stillPending?.status === "PENDING_CONFIRMATION";
    if (dOk) {
      pass("(d) yes before choice → ask again; second unclear → escalate; not confirmed");
    } else {
      fail(
        "(d) unclear streak",
        `1=${unclear1.action} 2=${unclear2.action} status=${stillPending?.status}`,
      );
    }

    // ---------- (e) changing 1→2 before yes ----------
    const draftE = await createDraftOrder(shopBoth.business.id, enCustomer.id, {
      totalPence: 3000,
      deliveryMethod: null,
    });
    const choice1 = await recordDraftDeliveryChoice({
      supabase: admin,
      businessId: shopBoth.business.id,
      customerId: enCustomer.id,
      customerPhoneE164: enCustomer.phone,
      threadId: draftE.thread_id as string,
      orderId: draftE.id as string,
      goodsTotalPence: 3000,
      settings: bothSettings,
      method: "collect",
    });
    const choice2 = await recordDraftDeliveryChoice({
      supabase: admin,
      businessId: shopBoth.business.id,
      customerId: enCustomer.id,
      customerPhoneE164: enCustomer.phone,
      threadId: draftE.thread_id as string,
      orderId: draftE.id as string,
      goodsTotalPence: 3000,
      settings: bothSettings,
      method: "delivery",
    });
    const { data: afterChange } = await admin
      .from("orders")
      .select("delivery_method, delivery_fee_pence")
      .eq("id", draftE.id)
      .single();
    const eOk =
      choice1.deliveryMethod === "collect" &&
      choice2.deliveryMethod === "delivery" &&
      afterChange?.delivery_method === "delivery" &&
      afterChange?.delivery_fee_pence === 350;
    if (eOk) {
      pass("(e) Changing collect→delivery before yes works", JSON.stringify(afterChange));
    } else {
      fail("(e) change choice", JSON.stringify({ choice1, choice2, afterChange }));
    }

    // ---------- (b)/(c)/(g) confirm with Stripe session ----------
    if (!shopBoth.connectAccountId) {
      fail(
        "(b/c) Stripe confirm checks skipped — set VERIFY_STRIPE_CONNECT_ACCOUNT_ID",
      );
    } else {
      // (b) delivery choice → yes
      const draftB = await createDraftOrder(shopBoth.business.id, enCustomer.id, {
        totalPence: 3000,
        deliveryMethod: "delivery",
        deliveryFeePence: 350,
      });
      // Need a product/variant for order_items for confirmDraftOrder
      const { data: product } = await admin
        .from("products")
        .insert({
          business_id: shopBoth.business.id,
          name: "DelChat Product",
          price_pence: 3000,
          active: true,
        })
        .select("id")
        .single();
      const { data: variant } = await admin
        .from("product_variants")
        .insert({
          product_id: product!.id,
          business_id: shopBoth.business.id,
          label: "default",
          track_inventory: false,
          stock_quantity: 0,
          reserved_quantity: 0,
        })
        .select("id")
        .single();
      await admin.from("order_items").insert({
        order_id: draftB.id,
        business_id: shopBoth.business.id,
        product_variant_id: variant!.id,
        quantity: 1,
        unit_price_pence: 3000,
      });

      const confirmB = await confirmDraftOrder({
        businessId: shopBoth.business.id,
        customerId: enCustomer.id,
        customerPhoneE164: enCustomer.phone,
        threadId: draftB.thread_id as string,
        orderId: draftB.id as string,
        usedAi: false,
        supabase: admin,
      });

      if (confirmB.action !== "confirmed") {
        fail("(b) confirm delivery", JSON.stringify(confirmB));
      } else {
        const { default: Stripe } = await import("stripe");
        const stripe = new Stripe(stripeKey, {
          apiVersion: "2026-06-24.dahlia" as Stripe.LatestApiVersion,
        });
        const sessionB = await stripe.checkout.sessions.retrieve(
          confirmB.checkoutSessionId,
          { expand: ["shipping_cost.shipping_rate"] },
        );
        const shippingOpts = sessionB.shipping_options ?? [];
        const hasAddress = Boolean(sessionB.shipping_address_collection);
        const appFee =
          typeof sessionB.payment_intent === "object" &&
          sessionB.payment_intent &&
          "application_fee_amount" in sessionB.payment_intent
            ? (sessionB.payment_intent as { application_fee_amount?: number | null })
                .application_fee_amount
            : null;
        // retrieve payment_intent separately if needed
        let applicationFeeAmount: number | null | undefined = appFee;
        if (typeof sessionB.payment_intent === "string") {
          const pi = await stripe.paymentIntents.retrieve(sessionB.payment_intent);
          applicationFeeAmount = pi.application_fee_amount;
        } else if (
          sessionB.payment_intent &&
          typeof sessionB.payment_intent === "object"
        ) {
          applicationFeeAmount = sessionB.payment_intent.application_fee_amount;
        }

        const { data: orderB } = await admin
          .from("orders")
          .select("delivery_method, delivery_fee_pence, total_pence")
          .eq("id", draftB.id)
          .single();

        const amountTotal = sessionB.amount_total ?? 0;
        const expectedTotal = 3000 + 350;
        const bOk =
          shippingOpts.length === 1 &&
          hasAddress &&
          orderB?.delivery_method === "delivery" &&
          orderB?.delivery_fee_pence === 350 &&
          amountTotal === expectedTotal &&
          (applicationFeeAmount == null ||
            applicationFeeAmount <= 3000); // fee on goods only
        if (bOk) {
          pass(
            "(b) Delivery choice → session with 1 shipping option + address; fee on goods",
            `amount_total=${amountTotal} app_fee=${applicationFeeAmount} opts=${shippingOpts.length}`,
          );
        } else {
          fail(
            "(b) delivery session",
            JSON.stringify({
              shippingOpts: shippingOpts.length,
              hasAddress,
              amountTotal,
              applicationFeeAmount,
              orderB,
            }),
          );
        }

        // (g) totals agree for delivery
        if (
          amountTotal === expectedTotal &&
          orderB?.total_pence === 3000 &&
          orderB?.delivery_fee_pence === 350
        ) {
          pass("(g-deliv) WhatsApp/session/DB totals agree for delivery");
        } else {
          fail(
            "(g-deliv) totals",
            JSON.stringify({ amountTotal, orderB, expectedTotal }),
          );
        }

        // (i) replay webhook persist — should not overwrite
        const methodBefore = orderB?.delivery_method;
        const feeBefore = orderB?.delivery_fee_pence;
        // mutate session shipping to something else and replay
        const fakeSession = {
          ...sessionB,
          shipping_cost: {
            amount_total: 0,
            shipping_rate: {
              metadata: { delivery_method: "collect" },
              display_name: "Collect in person",
            },
          },
        } as typeof sessionB;
        const persistResult = await persistOrderDeliveryChoice(
          admin,
          draftB.id as string,
          fakeSession,
        );
        const { data: orderAfterReplay } = await admin
          .from("orders")
          .select("delivery_method, delivery_fee_pence")
          .eq("id", draftB.id)
          .single();
        const iOk =
          !persistResult.wrote &&
          orderAfterReplay?.delivery_method === methodBefore &&
          orderAfterReplay?.delivery_fee_pence === feeBefore;
        if (iOk) {
          pass("(i) Replaying checkout.session.completed does not change method/fee");
        } else {
          fail(
            "(i) webhook idempotency",
            JSON.stringify({ persistResult, orderAfterReplay, methodBefore, feeBefore }),
          );
        }
      }

      // (c) collect choice FR buyer
      const draftC = await createDraftOrder(shopBoth.business.id, frCustomer.id, {
        totalPence: 3000,
        deliveryMethod: "collect",
        deliveryFeePence: 0,
      });
      await admin.from("order_items").insert({
        order_id: draftC.id,
        business_id: shopBoth.business.id,
        product_variant_id: variant!.id,
        quantity: 1,
        unit_price_pence: 3000,
      });

      // FR ack message check
      const ackFr = await recordDraftDeliveryChoice({
        supabase: admin,
        businessId: shopBoth.business.id,
        customerId: frCustomer.id,
        customerPhoneE164: frCustomer.phone,
        threadId: draftC.thread_id as string,
        orderId: draftC.id as string,
        goodsTotalPence: 3000,
        settings: bothSettings,
        method: "collect",
      });
      const { data: frMsg } = await admin
        .from("messages")
        .select("normalised_text")
        .eq("id", ackFr.outboundMessageId)
        .maybeSingle();
      const frText = (frMsg?.normalised_text as string) ?? "";

      const confirmC = await confirmDraftOrder({
        businessId: shopBoth.business.id,
        customerId: frCustomer.id,
        customerPhoneE164: frCustomer.phone,
        threadId: draftC.thread_id as string,
        orderId: draftC.id as string,
        usedAi: false,
        supabase: admin,
      });

      if (confirmC.action !== "confirmed") {
        fail("(c) confirm collect FR", JSON.stringify(confirmC));
      } else {
        const { default: Stripe } = await import("stripe");
        const stripe = new Stripe(stripeKey, {
          apiVersion: "2026-06-24.dahlia" as Stripe.LatestApiVersion,
        });
        const sessionC = await stripe.checkout.sessions.retrieve(
          confirmC.checkoutSessionId,
        );
        const shippingOptsC = sessionC.shipping_options ?? [];
        const hasAddressC = Boolean(
          sessionC.shipping_address_collection?.allowed_countries?.length,
        );
        const amountTotalC = sessionC.amount_total ?? 0;
        const { data: orderC } = await admin
          .from("orders")
          .select("delivery_method, delivery_fee_pence")
          .eq("id", draftC.id)
          .single();
        const { data: payMsg } = await admin
          .from("messages")
          .select("normalised_text")
          .eq("id", confirmC.outboundMessageId)
          .maybeSingle();
        const payText = (payMsg?.normalised_text as string) ?? "";

        const cOk =
          shippingOptsC.length === 1 &&
          !hasAddressC &&
          amountTotalC === 3000 &&
          orderC?.delivery_method === "collect" &&
          orderC?.delivery_fee_pence === 0 &&
          (frText.includes("Retrait") || frText.includes("gratuit")) &&
          (payText.includes("lien de paiement") || payText.includes("valable"));
        if (cOk) {
          pass(
            "(c) Collect FR → £0 option, no address collection, FR messages",
            `amount_total=${amountTotalC}`,
          );
        } else {
          fail(
            "(c) collect FR session",
            JSON.stringify({
              shippingOptsC: shippingOptsC.length,
              hasAddressC,
              amountTotalC,
              orderC,
              frText,
              payText,
            }),
          );
        }

        if (
          amountTotalC === 3000 &&
          orderC?.delivery_fee_pence === 0
        ) {
          pass("(g-collect) WhatsApp/session/DB totals agree for collect");
        }
      }
    }

    // ---------- (h) storefront-style session still gets both 30a options ----------
    if (shopBoth.connectAccountId) {
      const { data: sfOrder } = await admin
        .from("orders")
        .insert({
          business_id: shopBoth.business.id,
          customer_id: enCustomer.id,
          order_ref: `TF-SF${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
          status: "PENDING_CONFIRMATION",
          total_pence: 3000,
          channel: "storefront",
          delivery_method: null,
          delivery_fee_pence: 0,
        })
        .select("id, order_ref")
        .single();
      const { data: sfVariant } = await admin
        .from("product_variants")
        .select("id")
        .eq("business_id", shopBoth.business.id)
        .limit(1)
        .maybeSingle();
      if (sfVariant) {
        await admin.from("order_items").insert({
          order_id: sfOrder!.id,
          business_id: shopBoth.business.id,
          product_variant_id: sfVariant.id,
          quantity: 1,
          unit_price_pence: 3000,
        });
      }
      const sfSession = await createOrderCheckoutSession({
        connectedAccountId: shopBoth.connectAccountId,
        orderId: sfOrder!.id as string,
        orderRef: sfOrder!.order_ref as string,
        lineItems: [{ name: "Test Tea", unitAmountPence: 3000, quantity: 1 }],
        subscriptionStatus: "active",
      });
      const opts = sfSession.shipping_options ?? [];
      const hOk =
        opts.length === 2 &&
        Boolean(sfSession.shipping_address_collection?.allowed_countries?.length);
      if (hOk) {
        pass("(h) Storefront session still gets both 30a shipping options");
      } else {
        fail("(h) storefront options", JSON.stringify({ count: opts.length }));
      }
      // cleanup session
      try {
        const { getStripe } = await import("../src/lib/stripe/client.ts");
        await getStripe().checkout.sessions.expire(sfSession.id);
      } catch {
        /* ignore */
      }
    }

    // both-options helper
    if (offersBothDeliveryOptions(bothSettings)) {
      pass("offersBothDeliveryOptions helper");
    }

    const failed = results.filter((r) => !r.ok).length;
    console.log("\n=== Assertion table ===");
    for (const r of results) {
      console.log(`${r.ok ? "PASS" : "FAIL"}\t${r.name}`);
    }
    console.log(
      `\n${results.length - failed}/${results.length} passed in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    console.log("Migration: none");
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("Verify aborted:", err);
    exitCode = 1;
  } finally {
    console.log("\nCleaning up throwaway shops…");
    for (const shop of shops) {
      try {
        await deleteShop(shop);
        console.log(`Deleted ${shop.business.slug}`);
      } catch (e) {
        console.error(`Cleanup failed for ${shop.business.slug}:`, e);
      }
    }
    const { data: leftovers } = await admin
      .from("businesses")
      .select("id, slug, owner_user_id, name")
      .ilike("name", `ZZ-TEST-DELCHAT-${tag}%`);
    for (const row of leftovers ?? []) {
      if (row.slug === PILOT_SLUG) continue;
      try {
        await deleteShop({
          userId: row.owner_user_id as string,
          email: "",
          business: { id: row.id as string, slug: row.slug as string },
          connectAccountId: null,
        });
        console.log(`Swept leftover ${row.slug}`);
      } catch (e) {
        console.error(`Sweep failed for ${row.slug}:`, e);
      }
    }
  }

  process.exit(exitCode);
}

main();
