/**
 * Step 34b-3c-1 — buyer WhatsApp cancel of a late unshipped order.
 * Throwaway ZZ-TEST-BUYCAN-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Pure checks always; DB checks skip
 * until 20261220260000_buyer_cancel.sql is applied.
 *
 *   npx --yes tsx scripts/verify-buyer-cancel.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";

import {
  alreadyDispatchedText,
  cancelAckText,
  isCancellableByBuyer,
  isConfirmKeyword,
  lateNoticeCancelSentence,
  normaliseBuyerCancelText,
  parseCancelKeyword,
  step1CancelPrompt,
  trackingCancelSentence,
} from "../src/lib/orders/buyer-cancel.ts";
import { tryHandleBuyerLateCancel } from "../src/lib/orders/buyer-cancel-inbound.ts";
import {
  addCalendarDays,
  formatEstimateWindow,
  londonClock,
} from "../src/lib/orders/delivery-estimate.ts";
import {
  LATE_NOTICE_OFFERS_CANCEL,
  lateNoticeText,
  runningLateLine,
} from "../src/lib/orders/late-notice.ts";
import { buyerPaidTotalPence } from "../src/lib/orders/refund-order.ts";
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

const stripe = new Stripe(stripeKey, { apiVersion: "2026-06-24.dahlia" });
const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-BUYCAN-${tag}`;
const started = Date.now();

type Shop = {
  userId: string;
  businessId: string;
  sellerPhone: string;
  name: string;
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
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

function fakePhone(): string {
  return `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-buycan-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-buycan-${tag}-${suffix}@example.com`;
  const password = `ZzBuyCan-${tag}!aA1`;
  const sellerPhone = fakePhone();
  const name = `${NAME}-${suffix}`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
      dispatch_address_line1: "27 Old Gloucester Street",
      dispatch_city: "London",
      dispatch_postcode: "WC1N 3AX",
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    businessId: business.id as string,
    sellerPhone,
    name,
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_refunds").delete().in("order_id", orderIds);
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("order_shipments").delete().in("order_id", orderIds);
    await admin.from("disputes").delete().in("order_id", orderIds);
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
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("cancel_requested_at, cancelled_late_at, restocked_at")
    .limit(1);
  if (error) {
    console.warn("DB buyer-cancel columns missing.", error.message);
    return false;
  }
  return true;
}

async function createCustomer(
  businessId: string,
  lang: "en" | "fr" = "en",
) {
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: `ZZ-TEST-BUYCAN ${tag}`,
      preferred_language: lang,
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return { id: data.id as string, phone: data.phone_e164 as string };
}

type HeartbeatRow = Record<string, unknown>;

async function snapshotHeartbeats(): Promise<HeartbeatRow[]> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .order("job_name");
  if (error) throw error;
  return (data ?? []) as HeartbeatRow[];
}

async function restoreHeartbeats(rows: HeartbeatRow[]) {
  const { data: current, error: readError } = await admin
    .from("cron_heartbeats")
    .select("job_name");
  if (readError) throw readError;
  const keep = new Set(rows.map((row) => String(row.job_name)));
  for (const row of current ?? []) {
    const job = String(row.job_name);
    if (!keep.has(job)) {
      await admin.from("cron_heartbeats").delete().eq("job_name", job);
    }
  }
  for (const row of rows) {
    const { error } = await admin.from("cron_heartbeats").upsert(row, {
      onConflict: "job_name",
    });
    if (error) throw error;
  }
}

function heartbeatsMatch(before: HeartbeatRow[], after: HeartbeatRow[]): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

async function openSellerWindow(shop: Shop) {
  const now = new Date().toISOString();
  const { error } = await admin.from("customers").insert({
    business_id: shop.businessId,
    phone_e164: shop.sellerPhone,
    name: "Buyer Cancel Seller",
    preferred_language: "en",
    last_customer_message_at: now,
  });
  if (error) throw error;
}

async function createCatalog(businessId: string, stock: number) {
  const { data: product, error: pErr } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: `ZZ Cancel Tea ${tag}`,
      price_pence: 1500,
      active: true,
      size_class: "small",
    })
    .select("id")
    .single();
  if (pErr) throw pErr;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      business_id: businessId,
      label: "default",
      track_inventory: true,
      stock_quantity: stock,
      reserved_quantity: 0,
      weight_grams: 500,
    })
    .select("id, stock_quantity")
    .single();
  if (vErr) throw vErr;
  return { productId: product.id as string, variantId: variant.id as string };
}

async function paidIntent(amount: number, orderRef: string): Promise<string> {
  const pi = await stripe.paymentIntents.create({
    amount,
    currency: "gbp",
    payment_method_types: ["card"],
    payment_method: "pm_card_visa",
    confirm: true,
    metadata: { order_ref: orderRef, zz_test: tag },
  });
  if (pi.status !== "succeeded") {
    throw new Error(`PI status ${pi.status}`);
  }
  return pi.id;
}

async function createOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  opts: {
    status?: string;
    delivery?: "delivery" | "collect";
    dispatchBy: string | null;
    qty?: number;
    withPayment?: boolean;
    threadId?: string;
  },
) {
  const qty = opts.qty ?? 2;
  const goods = 1500 * qty;
  const delivery = opts.delivery === "collect" ? 0 : 449;
  const orderRef = `TF-BC${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const pi =
    opts.withPayment === false
      ? null
      : await paidIntent(goods + delivery, orderRef);
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: orderRef,
      status: opts.status ?? "PAID",
      total_pence: goods,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.delivery ?? "delivery",
      delivery_service: "standard",
      delivery_fee_pence: delivery,
      delivery_courier_cost_pence: delivery ? 285 : 0,
      seller_transfer_pence: 0,
      stripe_payment_intent_id: pi,
      dispatch_by: opts.dispatchBy,
      thread_id: opts.threadId ?? randomUUID(),
      shipping_address: {
        line1: "10 Downing Street",
        city: "London",
        postcode: "SW1A 2AA",
        country: "GB",
      },
    })
    .select("id, order_ref, status, total_pence, delivery_fee_pence, thread_id")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: businessId,
    product_variant_id: variantId,
    quantity: qty,
    unit_price_pence: 1500,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, order_ref, status, cancel_requested_at, cancelled_late_at, restocked_at, labels_claimed_at, refunded_amount_pence",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readStock(variantId: string): Promise<number> {
  const { data, error } = await admin
    .from("product_variants")
    .select("stock_quantity")
    .eq("id", variantId)
    .single();
  if (error) throw error;
  return Number(data.stock_quantity) || 0;
}

async function refundCount(orderId: string): Promise<number> {
  const { data, error } = await admin
    .from("order_refunds")
    .select("id, amount_pence")
    .eq("order_id", orderId);
  if (error) throw error;
  return (data ?? []).length;
}

async function refundAmount(orderId: string): Promise<number> {
  const { data } = await admin
    .from("order_refunds")
    .select("amount_pence")
    .eq("order_id", orderId)
    .maybeSingle();
  return Number(data?.amount_pence) || 0;
}

async function buyerTexts(customerId: string): Promise<string[]> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

async function sellerTexts(shop: Shop): Promise<string[]> {
  const { data: customer } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (!customer) return [];
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customer.id)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

async function inbound(params: {
  shop: Shop;
  buyer: { id: string; phone: string };
  threadId: string;
  text: string;
  now?: Date;
  cancelDeps?: Parameters<typeof tryHandleBuyerLateCancel>[0]["cancelDeps"];
}) {
  return tryHandleBuyerLateCancel({
    businessId: params.shop.businessId,
    customerId: params.buyer.id,
    customerPhoneE164: params.buyer.phone,
    threadId: params.threadId,
    messageText: params.text,
    supabase: admin,
    now: params.now,
    cancelDeps: params.cancelDeps,
  });
}

async function main() {
  let exitCode = 0;
  const shops: Shop[] = [];
  let heartbeatBefore: HeartbeatRow[] = [];
  let heartbeatCaptured = false;

  const today = londonClock(new Date()).ymd;
  const lateBy = addCalendarDays(today, -2);
  const notLateBy = addCalendarDays(today, 2);

  try {
    check(
      "normalise CANCEL TF-ABC123",
      normaliseBuyerCancelText("  CANCEL  TF-ABC123! ") === "cancel tf-abc123",
    );
    check(
      "keyword CANCEL",
      parseCancelKeyword("CANCEL")?.orderRef === null,
    );
    check(
      "keyword cancel order",
      parseCancelKeyword("Cancel Order")?.matched === true,
    );
    check(
      "keyword annuler with accent/punct",
      parseCancelKeyword("  Annuler. ")?.matched === true,
    );
    check(
      "keyword annuler la commande",
      parseCancelKeyword("annuler la commande")?.matched === true,
    );
    check(
      "keyword CANCEL TF-ABC123 extracts ref",
      parseCancelKeyword("CANCEL TF-ABC123")?.orderRef === "TF-ABC123",
    );
    check("yes is not a cancel keyword", parseCancelKeyword("yes") === null);
    check("oui is not a cancel keyword", parseCancelKeyword("oui") === null);
    check(
      "please cancel my subscription is not a keyword",
      parseCancelKeyword("please cancel my subscription") === null,
    );
    check(
      "cancelled? is not a keyword",
      parseCancelKeyword("cancelled?") === null,
    );
    check("confirm is a confirm keyword", isConfirmKeyword("CONFIRM"));
    check("confirmer is a confirm keyword", isConfirmKeyword("Confirmer"));
    check("yes is not a confirm keyword", !isConfirmKeyword("yes"));
    check("oui is not a confirm keyword", !isConfirmKeyword("oui"));

    const latePaid = {
      status: "PAID",
      delivery_method: "delivery",
      deleted_at: null,
      dispatch_by: lateBy,
    };
    check(
      "late paid delivery is cancellable",
      isCancellableByBuyer(latePaid, today),
    );
    check(
      "not-late is not cancellable",
      !isCancellableByBuyer({ ...latePaid, dispatch_by: notLateBy }, today),
    );
    check(
      "dispatched is not cancellable",
      !isCancellableByBuyer({ ...latePaid, status: "DISPATCHED" }, today),
    );
    check(
      "collect is not cancellable",
      !isCancellableByBuyer({ ...latePaid, delivery_method: "collect" }, today),
    );
    check(
      "unpaid is not cancellable",
      !isCancellableByBuyer(
        { ...latePaid, status: "AWAITING_PAYMENT" },
        today,
      ),
    );
    check(
      "refunded is not cancellable",
      !isCancellableByBuyer({ ...latePaid, status: "REFUNDED" }, today),
    );
    check(
      "open dispute is not cancellable",
      !isCancellableByBuyer({ ...latePaid, hasOpenDispute: true }, today),
    );

    const step1En = step1CancelPrompt({
      lang: "en",
      orderRef: "TF-ABC123",
      totalLabel: "£19.49",
    });
    const step1Fr = step1CancelPrompt({
      lang: "fr",
      orderRef: "TF-ABC123",
      totalLabel: "£19.49",
    });
    check(
      "EN step 1 prompt",
      step1En ===
        "You asked to cancel order TF-ABC123 (£19.49 incl. delivery). Reply CONFIRM to cancel it and receive a full refund, or ignore this message to keep your order.",
      step1En,
    );
    check(
      "FR step 1 prompt",
      step1Fr.includes("TF-ABC123") &&
        step1Fr.includes("CONFIRMER") &&
        step1Fr.includes("remboursement intégral"),
      step1Fr,
    );
    const ackEn = cancelAckText({
      lang: "en",
      orderRef: "TF-ABC123",
      amountLabel: "£19.49",
    });
    check(
      "EN acknowledgement",
      ackEn ===
        "Order TF-ABC123 is cancelled. Your refund of £19.49 is on its way and can take 5 to 10 working days to appear.",
      ackEn,
    );
    check(
      "FR acknowledgement",
      cancelAckText({
        lang: "fr",
        orderRef: "TF-ABC123",
        amountLabel: "£19.49",
      }).includes("5 à 10 jours ouvrés"),
    );
    check("LATE_NOTICE_OFFERS_CANCEL is true", LATE_NOTICE_OFFERS_CANCEL === true);
    check(
      "EN late-notice cancel sentence",
      lateNoticeCancelSentence("en") ===
        "If you would rather cancel and be refunded in full, reply CANCEL.",
    );
    check(
      "FR late-notice cancel sentence",
      lateNoticeCancelSentence("fr") ===
        "Si vous préférez annuler et être remboursé intégralement, répondez ANNULER.",
    );
    const noticeEn = lateNoticeText({
      lang: "en",
      orderRef: "TF-ABC123",
      shopName: "Shop",
      window: "Wed 23 – Thu 24 Dec",
      url: "https://jelillow.com/t/TF-ABC123",
      offersCancel: true,
    });
    check(
      "late notice includes cancel sentence",
      noticeEn.endsWith(lateNoticeCancelSentence("en")),
      noticeEn,
    );
    check(
      "tracking late line includes cancel sentence",
      runningLateLine("2026-07-17", "2026-07-20", "en").includes(
        trackingCancelSentence("en"),
      ) &&
        runningLateLine("2026-07-17", "2026-07-20", "fr").includes(
          trackingCancelSentence("fr"),
        ),
    );
    const julyFr = formatEstimateWindow("2026-07-17", "2026-07-20", "fr");
    const julyNotice = lateNoticeText({
      lang: "fr",
      orderRef: "TF-ABC123",
      shopName: "Shop",
      window: julyFr,
      url: "https://jelillow.com/t/TF-ABC123",
      offersCancel: true,
    });
    check(
      "FR juil. keeps one dot",
      julyFr.includes("juil.") &&
        !julyNotice.includes("juil..") &&
        !julyNotice.includes(".."),
      `${julyFr} | ${julyNotice}`,
    );

    heartbeatBefore = await snapshotHeartbeats();
    heartbeatCaptured = true;

    if (!(await columnsReady())) {
      skipped.push(
        "DB buyer-cancel checks skipped until 20261220260000_buyer_cancel.sql is applied",
      );
    } else {
      const shop = await createShop("a");
      const other = await createShop("b");
      shops.push(shop, other);
      await openSellerWindow(shop);
      await openSellerWindow(other);
      const buyer = await createCustomer(shop.businessId, "en");
      const buyerFr = await createCustomer(shop.businessId, "fr");
      const otherBuyer = await createCustomer(other.businessId, "en");
      const catalog = await createCatalog(shop.businessId, 8);
      const otherCatalog = await createCatalog(other.businessId, 8);

      const happy = await createOrder(
        shop.businessId,
        buyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const threadHappy = String(happy.thread_id);
      const step1 = await inbound({
        shop,
        buyer,
        threadId: threadHappy,
        text: "CANCEL",
      });
      const afterStep1 = await readOrder(happy.id as string);
      const texts1 = await buyerTexts(buyer.id);
      check(
        "CANCEL with one late order → STEP 1, no refund yet",
        step1.handled === true &&
          Boolean(afterStep1?.cancel_requested_at) &&
          afterStep1?.status === "PAID" &&
          (await refundCount(happy.id as string)) === 0 &&
          (texts1.at(-1) ?? "").includes(String(happy.order_ref)) &&
          (texts1.at(-1) ?? "").includes("Reply CONFIRM"),
        JSON.stringify({ step1, afterStep1, last: texts1.at(-1) }),
      );

      const paidTotal = buyerPaidTotalPence({
        total_pence: Number(happy.total_pence),
        delivery_fee_pence: Number(happy.delivery_fee_pence),
      });
      const stockBefore = await readStock(catalog.variantId);
      const confirm = await inbound({
        shop,
        buyer,
        threadId: threadHappy,
        text: "CONFIRM",
      });
      const afterConfirm = await readOrder(happy.id as string);
      const stockAfter = await readStock(catalog.variantId);
      const sellerAfter = await sellerTexts(shop);
      const buyerAfter = await buyerTexts(buyer.id);
      check(
        "CONFIRM within 24h → full refund, restock once, seller once, buyer ack",
        confirm.handled === true &&
          (await refundCount(happy.id as string)) === 1 &&
          (await refundAmount(happy.id as string)) === paidTotal &&
          paidTotal === 3449 &&
          stockAfter === stockBefore + 2 &&
          Boolean(afterConfirm?.cancelled_late_at) &&
          Boolean(afterConfirm?.restocked_at) &&
          afterConfirm?.status === "REFUND_PENDING" &&
          afterConfirm?.labels_claimed_at == null &&
          sellerAfter.filter((t) =>
            t.includes(
              `Order ${happy.order_ref} was cancelled by the buyer because it was late`,
            ),
          ).length === 1 &&
          (buyerAfter.at(-1) ?? "").includes(
            `Order ${happy.order_ref} is cancelled`,
          ),
        JSON.stringify({
          confirm,
          afterConfirm,
          paidTotal,
          stockBefore,
          stockAfter,
          sellerAfter,
          lastBuyer: buyerAfter.at(-1),
        }),
      );

      const confirmAgain = await inbound({
        shop,
        buyer,
        threadId: threadHappy,
        text: "CONFIRM",
      });
      check(
        "CONFIRM again → no second refund, no second restock",
        (await refundCount(happy.id as string)) === 1 &&
          (await readStock(catalog.variantId)) === stockAfter &&
          (await sellerTexts(shop)).filter((t) =>
            t.includes("was cancelled by the buyer"),
          ).length === 1,
        JSON.stringify({ confirmAgain }),
      );

      const expired = await createOrder(
        shop.businessId,
        buyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      await admin
        .from("orders")
        .update({
          cancel_requested_at: new Date(
            Date.now() - 25 * 60 * 60 * 1000,
          ).toISOString(),
        })
        .eq("id", expired.id);
      const expiredConfirm = await inbound({
        shop,
        buyer,
        threadId: String(expired.thread_id),
        text: "CONFIRM",
      });
      check(
        "CONFIRM after 24h → no refund, normal pipeline",
        expiredConfirm.handled === false &&
          (await refundCount(expired.id as string)) === 0 &&
          (await readOrder(expired.id as string))?.status === "PAID",
        JSON.stringify(expiredConfirm),
      );

      const noReq = await createOrder(
        shop.businessId,
        buyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const noReqConfirm = await inbound({
        shop,
        buyer,
        threadId: String(noReq.thread_id),
        text: "CONFIRM",
      });
      check(
        "CONFIRM with no prior request → normal pipeline, nothing cancelled",
        noReqConfirm.handled === false &&
          (await refundCount(noReq.id as string)) === 0 &&
          (await readOrder(noReq.id as string))?.cancelled_late_at == null,
        JSON.stringify(noReqConfirm),
      );

      const notLateBuyer = await createCustomer(shop.businessId, "en");
      const notLate = await createOrder(
        shop.businessId,
        notLateBuyer.id,
        catalog.variantId,
        { dispatchBy: notLateBy },
      );
      const notLateCancel = await inbound({
        shop,
        buyer: notLateBuyer,
        threadId: String(notLate.thread_id),
        text: "CANCEL",
      });
      check(
        "CANCEL for a not-late order is not intercepted",
        notLateCancel.handled === false &&
          (await readOrder(notLate.id as string))?.cancel_requested_at == null,
        JSON.stringify(notLateCancel),
      );

      const multiBuyer = await createCustomer(shop.businessId, "en");
      const multiA = await createOrder(
        shop.businessId,
        multiBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const multiB = await createOrder(
        shop.businessId,
        multiBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const multiAsk = await inbound({
        shop,
        buyer: multiBuyer,
        threadId: String(multiA.thread_id),
        text: "CANCEL",
      });
      const multiTexts = await buyerTexts(multiBuyer.id);
      check(
        "several late orders → asks for a reference",
        multiAsk.handled === true &&
          (multiTexts.at(-1) ?? "").includes(String(multiA.order_ref)) &&
          (multiTexts.at(-1) ?? "").includes(String(multiB.order_ref)) &&
          /CANCEL/.test(multiTexts.at(-1) ?? ""),
        multiTexts.at(-1) ?? "",
      );
      const multiPick = await inbound({
        shop,
        buyer: multiBuyer,
        threadId: String(multiA.thread_id),
        text: `CANCEL ${multiA.order_ref}`,
      });
      check(
        "CANCEL <ref> then works",
        multiPick.handled === true &&
          Boolean((await readOrder(multiA.id as string))?.cancel_requested_at) &&
          (await readOrder(multiB.id as string))?.cancel_requested_at == null,
        JSON.stringify(multiPick),
      );

      const twoBuyer = await createCustomer(shop.businessId, "en");
      const twoA = await createOrder(
        shop.businessId,
        twoBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const twoB = await createOrder(
        shop.businessId,
        twoBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const twoAsk = await inbound({
        shop,
        buyer: twoBuyer,
        threadId: String(twoA.thread_id),
        text: "CANCEL",
      });
      const twoTexts = await buyerTexts(twoBuyer.id);
      const twoAskAction =
        twoAsk.handled === true
          ? String((twoAsk.outcome as { replyAction?: string }).replyAction ?? "")
          : "";
      check(
        "two late PAID orders + bare CANCEL → ask for a ref, no request, no refund",
        twoAsk.handled === true &&
          twoAskAction === "late_cancel_need_ref" &&
          (twoTexts.at(-1) ?? "").includes(String(twoA.order_ref)) &&
          (twoTexts.at(-1) ?? "").includes(String(twoB.order_ref)) &&
          (await readOrder(twoA.id as string))?.cancel_requested_at == null &&
          (await readOrder(twoB.id as string))?.cancel_requested_at == null &&
          (await refundCount(twoA.id as string)) === 0 &&
          (await refundCount(twoB.id as string)) === 0,
        JSON.stringify({ twoAsk, last: twoTexts.at(-1) }),
      );
      const twoPick = await inbound({
        shop,
        buyer: twoBuyer,
        threadId: String(twoA.thread_id),
        text: `CANCEL ${twoA.order_ref}`,
      });
      const twoPickTexts = await buyerTexts(twoBuyer.id);
      const twoPickAction =
        twoPick.handled === true
          ? String((twoPick.outcome as { replyAction?: string }).replyAction ?? "")
          : "";
      check(
        "same buyer CANCEL <ref> → step 1 for that order only",
        twoPick.handled === true &&
          twoPickAction === "late_cancel_step1" &&
          (twoPickTexts.at(-1) ?? "").includes(String(twoA.order_ref)) &&
          (twoPickTexts.at(-1) ?? "").includes("Reply CONFIRM") &&
          Boolean((await readOrder(twoA.id as string))?.cancel_requested_at) &&
          (await readOrder(twoB.id as string))?.cancel_requested_at == null &&
          (await refundCount(twoA.id as string)) === 0 &&
          (await refundCount(twoB.id as string)) === 0,
        JSON.stringify({ twoPick, last: twoPickTexts.at(-1) }),
      );

      const foreign = await createOrder(
        other.businessId,
        otherBuyer.id,
        otherCatalog.variantId,
        { dispatchBy: lateBy },
      );
      const foreignAsk = await inbound({
        shop,
        buyer,
        threadId: threadHappy,
        text: `CANCEL ${foreign.order_ref}`,
      });
      const buyerNow = await buyerTexts(buyer.id);
      check(
        "someone else's order reference is not intercepted and reveals nothing",
        foreignAsk.handled === false &&
          !buyerNow.some((t) => t.includes(String(foreign.order_ref))),
        JSON.stringify({ foreignAsk, last: buyerNow.at(-1) }),
      );

      const raceBuyer = await createCustomer(shop.businessId, "en");
      const race = await createOrder(
        shop.businessId,
        raceBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      await inbound({
        shop,
        buyer: raceBuyer,
        threadId: String(race.thread_id),
        text: "CANCEL",
      });
      await admin
        .from("orders")
        .update({ status: "DISPATCHED" })
        .eq("id", race.id);
      const stockRace = await readStock(catalog.variantId);
      const raceConfirm = await inbound({
        shop,
        buyer: raceBuyer,
        threadId: String(race.thread_id),
        text: "CONFIRM",
      });
      const raceTexts = await buyerTexts(raceBuyer.id);
      check(
        "dispatched between CANCEL and CONFIRM → truthful reply, no refund, no restock",
        raceConfirm.handled === true &&
          (raceTexts.at(-1) ?? "") ===
            alreadyDispatchedText({
              lang: "en",
              orderRef: String(race.order_ref),
            }) &&
          (await refundCount(race.id as string)) === 0 &&
          (await readStock(catalog.variantId)) === stockRace &&
          (await readOrder(race.id as string))?.restocked_at == null,
        JSON.stringify({ raceConfirm, last: raceTexts.at(-1) }),
      );

      const busyBuyer = await createCustomer(shop.businessId, "en");
      const busy = await createOrder(
        shop.businessId,
        busyBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      await inbound({
        shop,
        buyer: busyBuyer,
        threadId: String(busy.thread_id),
        text: "CANCEL",
      });
      await admin
        .from("orders")
        .update({ labels_claimed_at: new Date().toISOString() })
        .eq("id", busy.id);
      const stockBusy = await readStock(catalog.variantId);
      const busyConfirm = await inbound({
        shop,
        buyer: busyBuyer,
        threadId: String(busy.thread_id),
        text: "CONFIRM",
      });
      const busyTexts = await buyerTexts(busyBuyer.id);
      const busyAfter = await readOrder(busy.id as string);
      check(
        "label purchase claim held → try again, nothing changed",
        busyConfirm.handled === true &&
          /try again in a minute/i.test(busyTexts.at(-1) ?? "") &&
          busyAfter?.status === "PAID" &&
          (await refundCount(busy.id as string)) === 0 &&
          (await readStock(catalog.variantId)) === stockBusy &&
          Boolean(busyAfter?.labels_claimed_at),
        JSON.stringify({ busyConfirm, last: busyTexts.at(-1), busyAfter }),
      );
      await admin
        .from("orders")
        .update({ labels_claimed_at: null })
        .eq("id", busy.id);

      const disputeBuyer = await createCustomer(shop.businessId, "en");
      const disputed = await createOrder(
        shop.businessId,
        disputeBuyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const { error: dErr } = await admin.from("disputes").insert({
        business_id: shop.businessId,
        order_id: disputed.id,
        stripe_dispute_id: `dp_zz_${tag}`,
        stripe_charge_id: "ch_zz_test",
        amount_pence: 3449,
        currency: "gbp",
        reason: "general",
        status: "needs_response",
        evidence_status: "draft",
      });
      if (dErr) throw dErr;
      const disputeCancel = await inbound({
        shop,
        buyer: disputeBuyer,
        threadId: String(disputed.thread_id),
        text: "CANCEL",
      });
      check(
        "open dispute → not cancellable, CANCEL not intercepted",
        disputeCancel.handled === false &&
          (await readOrder(disputed.id as string))?.cancel_requested_at == null,
        JSON.stringify(disputeCancel),
      );

      const failBuyerRow = await createCustomer(shop.businessId, "en");
      const failOrder = await createOrder(
        shop.businessId,
        failBuyerRow.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      await inbound({
        shop,
        buyer: failBuyerRow,
        threadId: String(failOrder.thread_id),
        text: "CANCEL",
      });
      const stockFail = await readStock(catalog.variantId);
      const sellerBeforeFail = (await sellerTexts(shop)).length;
      const failConfirm = await inbound({
        shop,
        buyer: failBuyerRow,
        threadId: String(failOrder.thread_id),
        text: "CONFIRM",
        cancelDeps: {
          initiateRefund: async () => {
            throw new Error("injected_refund_failure");
          },
        },
      });
      const failAfter = await readOrder(failOrder.id as string);
      const failBuyer = await buyerTexts(failBuyerRow.id);
      const failSeller = await sellerTexts(shop);
      check(
        "refund failure → buyer told, seller alerted, stock not restocked, claim released",
        failConfirm.handled === true &&
          /could not cancel it right now/i.test(failBuyer.at(-1) ?? "") &&
          failSeller.length === sellerBeforeFail + 1 &&
          /could not cancel order/i.test(failSeller.at(-1) ?? "") &&
          (await readStock(catalog.variantId)) === stockFail &&
          failAfter?.status === "PAID" &&
          failAfter?.restocked_at == null &&
          failAfter?.labels_claimed_at == null &&
          (await refundCount(failOrder.id as string)) === 0,
        JSON.stringify({
          failConfirm,
          lastBuyer: failBuyer.at(-1),
          lastSeller: failSeller.at(-1),
          failAfter,
        }),
      );

      const yesOrder = await createOrder(
        shop.businessId,
        buyer.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      await inbound({
        shop,
        buyer,
        threadId: String(yesOrder.thread_id),
        text: "CANCEL",
      });
      const draftThread = randomUUID();
      const { data: draft, error: draftErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: buyer.id,
          order_ref: `TF-DR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
          status: "PENDING_CONFIRMATION",
          total_pence: 1500,
          refunded_amount_pence: 0,
          channel: "whatsapp",
          thread_id: draftThread,
        })
        .select("id, status")
        .single();
      if (draftErr) throw draftErr;
      const yesCancel = await inbound({
        shop,
        buyer,
        threadId: draftThread,
        text: "YES",
      });
      const draftReply = await tryHandleDraftReply({
        businessId: shop.businessId,
        customerId: buyer.id,
        customerPhoneE164: buyer.phone,
        threadId: draftThread,
        messageText: "YES",
        supabase: admin,
      });
      const yesLate = await readOrder(yesOrder.id as string);
      check(
        "YES with pending cancel and open draft confirms the draft path, cancels nothing",
        yesCancel.handled === false &&
          draftReply.handled === true &&
          yesLate?.status === "PAID" &&
          yesLate?.cancelled_late_at == null &&
          (await refundCount(yesOrder.id as string)) === 0,
        JSON.stringify({ yesCancel, draftReply, yesLate, draft }),
      );

      const frOrder = await createOrder(
        shop.businessId,
        buyerFr.id,
        catalog.variantId,
        { dispatchBy: lateBy },
      );
      const frStep = await inbound({
        shop,
        buyer: buyerFr,
        threadId: String(frOrder.thread_id),
        text: "ANNULER",
      });
      const frTexts = await buyerTexts(buyerFr.id);
      check(
        "FR STEP 1 copy",
        frStep.handled === true &&
          (frTexts.at(-1) ?? "").includes("CONFIRMER") &&
          (frTexts.at(-1) ?? "").includes(String(frOrder.order_ref)),
        frTexts.at(-1) ?? "",
      );

    }
  } catch (err) {
    console.error("verify-buyer-cancel crashed:", err);
    exitCode = 1;
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
    if (heartbeatCaptured) {
      try {
        await restoreHeartbeats(heartbeatBefore);
      } catch (e) {
        console.error(
          "heartbeat restore failed",
          e instanceof Error ? e.message : e,
        );
      }
    }
  }

  if (heartbeatCaptured) {
    try {
      const heartbeatAfter = await snapshotHeartbeats();
      check(
        "cron_heartbeats rows left unchanged",
        heartbeatsMatch(heartbeatBefore, heartbeatAfter),
        JSON.stringify({ before: heartbeatBefore, after: heartbeatAfter }),
      );
    } catch (e) {
      fail(
        "cron_heartbeats rows left unchanged",
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
  );
  if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed > 0) exitCode = 1;
  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
