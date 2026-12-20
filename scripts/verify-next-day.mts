/**
 * Step 34a-2 — Next day delivery option + buyer choice.
 * Throwaway ZZ-TEST-NEXTDAY-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Pure checks always; DB checks skip
 * until migration 20261220140000_next_day_option.sql is applied.
 *
 *   npx --yes tsx scripts/verify-next-day.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { t } from "../src/lib/i18n/index.ts";
import { buildDraftConfirmationText } from "../src/lib/orders/create-draft-order.ts";
import {
  handleUnclearDeliveryChoice,
  recordDraftDeliveryChoice,
} from "../src/lib/orders/delivery-choice-reply.ts";
import {
  defaultDispatchSchedule,
  estimateDelivery,
  formatEstimateWindow,
  liveServiceEstimate,
  londonClock,
  type DispatchSchedule,
} from "../src/lib/orders/delivery-estimate.ts";
import {
  buildSingleCheckoutShippingOption,
  deliveryChargePence,
  detectDeliveryChoiceReply,
  formatDeliveryChoiceList,
  nextDayOffered,
  orderDeliveryPersistFields,
  settingsForPackResult,
  type ShopDeliverySettings,
} from "../src/lib/orders/delivery-options.ts";
import {
  NEXT_DAY_RATES,
  deliveryQuote,
} from "../src/lib/orders/delivery-rates.ts";
import { persistOrderDeliveryEstimate } from "../src/lib/orders/persist-delivery-choice.ts";
import {
  largestParcelSize,
  packParcels,
} from "../src/lib/orders/parcel-packing.ts";
import {
  freeDeliveryCourierCostForPayout,
  refundSellerReversalPence,
  sellerTransferPence,
} from "../src/lib/orders/seller-payout.ts";
import { fetchPublicTrackingOrder } from "../src/lib/tracking/public-order.ts";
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

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-NEXTDAY-${tag}`;

type Shop = { userId: string; businessId: string };

const results: Array<{ ok: boolean; name: string }> = [];
const skipped: string[] = [];

function pass(name: string) {
  results.push({ ok: true, name });
  console.log(`PASS  ${name}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

const weekday: DispatchSchedule = defaultDispatchSchedule();

const shopOff: ShopDeliverySettings = {
  collectEnabled: true,
  deliveryEnabled: true,
  deliveryStandardPence: 9999,
  freeThresholdPence: null,
  nextDayEnabled: false,
};
const shopOn: ShopDeliverySettings = {
  ...shopOff,
  nextDayEnabled: true,
};
const shopFreeAt: ShopDeliverySettings = {
  ...shopOn,
  freeThresholdPence: 5000,
};

function atLondon(ymd: string, hour: number, minute = 0): Date {
  for (let utcHour = -3; utcHour <= 27; utcHour += 1) {
    const probe = new Date(`${ymd}T00:00:00.000Z`);
    probe.setUTCHours(utcHour, minute, 0, 0);
    const clock = londonClock(probe);
    if (clock.ymd === ymd && clock.hour === hour) return probe;
  }
  throw new Error(`no London instant for ${ymd} ${hour}:${minute}`);
}

function expectNextDay(
  name: string,
  at: Date,
  expected: { dispatchBy: string; from: string; to: string },
) {
  const got = estimateDelivery({ at, schedule: weekday, service: "next_day" });
  if (
    got.dispatchBy === expected.dispatchBy &&
    got.from === expected.from &&
    got.to === expected.to &&
    got.from === got.to
  ) {
    pass(name);
  } else {
    fail(name, JSON.stringify(got));
  }
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-nextday-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-nextday-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzNext-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  // Same fake Ofcom drama range other throwaway scripts use: 07700 900xxx.
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: phone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      delivery_free_threshold_pence: 5000,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
      next_day_enabled: false,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return { userId, businessId: business.id as string };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id, thread_id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  const threadIds = [
    ...new Set(
      (orders ?? [])
        .map((o) => (o as { thread_id?: string | null }).thread_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (threadIds.length) {
    await admin.from("messages").delete().in("thread_id", threadIds);
  }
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
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("businesses")
    .select("next_day_enabled")
    .limit(1);
  if (error) {
    console.warn("DB businesses.next_day_enabled missing — apply migration.", error.message);
    return false;
  }
  const { error: orderErr } = await admin
    .from("orders")
    .select("delivery_service")
    .limit(1);
  if (orderErr) {
    console.warn("DB orders.delivery_service missing — apply migration.", orderErr.message);
    return false;
  }
  return true;
}

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  let exitCode = 1;

  try {
    const shopQuote = {
      deliveryEnabled: true,
      freeThresholdPence: null as number | null,
    };

    const qSmall = deliveryQuote("small", 3000, shopQuote, "next_day");
    if (qSmall?.buyerFeePence === 749 && qSmall.courierCostPence === 603) {
      pass("NEXT_DAY quote: 1 small → 749 / 603");
    } else fail("NEXT_DAY 1 small", JSON.stringify(qSmall));

    const qLetter = deliveryQuote("letter", 3000, shopQuote, "next_day");
    if (qLetter?.buyerFeePence === 749 && qLetter.courierCostPence === 603) {
      pass("NEXT_DAY quote: 1 letter → 749 / 603");
    } else fail("NEXT_DAY 1 letter", JSON.stringify(qLetter));

    const qMedium = deliveryQuote("medium", 3000, shopQuote, "next_day");
    if (qMedium?.buyerFeePence === 949 && qMedium.courierCostPence === 780) {
      pass("NEXT_DAY quote: 1 medium → 949 / 780");
    } else fail("NEXT_DAY 1 medium", JSON.stringify(qMedium));

    const qLarge = deliveryQuote("large", 3000, shopQuote, "next_day");
    if (qLarge?.buyerFeePence === 1199 && qLarge.courierCostPence === 950) {
      pass("NEXT_DAY quote: 1 large → 1199 / 950");
    } else fail("NEXT_DAY 1 large", JSON.stringify(qLarge));

    const seven = packParcels([{ sizeClass: "small", quantity: 7 }]);
    if (seven.ok && seven.parcels.map((p) => p.size).join(",") === "large") {
      const qSeven = deliveryQuote(seven.parcels, 3000, shopQuote, "next_day");
      if (qSeven?.buyerFeePence === 1199) {
        pass("NEXT_DAY quote: 7 small → large → 1199");
      } else fail("NEXT_DAY 7 small quote", JSON.stringify(qSeven));
    } else fail("7 small pack", JSON.stringify(seven));

    const ten = packParcels([{ sizeClass: "small", quantity: 10 }]);
    if (
      ten.ok &&
      ten.parcels.map((p) => p.size).join(",") === "large,medium"
    ) {
      const qTen = deliveryQuote(ten.parcels, 3000, shopQuote, "next_day");
      const expectedBuyer =
        NEXT_DAY_RATES.large.buyerFeePence + NEXT_DAY_RATES.medium.buyerFeePence;
      const expectedCourier =
        NEXT_DAY_RATES.large.courierCostPence +
        NEXT_DAY_RATES.medium.courierCostPence;
      if (
        qTen?.buyerFeePence === expectedBuyer &&
        qTen.courierCostPence === expectedCourier
      ) {
        pass(
          `NEXT_DAY quote: 10 small → large+medium sums per parcel (${expectedBuyer}/${expectedCourier})`,
        );
      } else fail("NEXT_DAY two-parcel quote", JSON.stringify(qTen));
    } else fail("10 small pack", JSON.stringify(ten));

    const over = packParcels([
      { sizeClass: "large", quantity: 1, weightGrams: 15001 },
    ]);
    const overSettings = settingsForPackResult(shopOn, over);
    if (
      !over.ok &&
      over.reason === "too_heavy" &&
      !nextDayOffered(overSettings)
    ) {
      pass("Next day not offered when a unit exceeds the Large limit");
    } else fail("over Large limit", JSON.stringify({ over, overSettings }));

    const freeStandard = deliveryQuote("small", 5000, {
      deliveryEnabled: true,
      freeThresholdPence: 5000,
    });
    const freeNext = deliveryQuote(
      "small",
      5000,
      { deliveryEnabled: true, freeThresholdPence: 5000 },
      "next_day",
    );
    if (
      freeStandard?.buyerFeePence === 0 &&
      freeNext?.buyerFeePence === 749
    ) {
      pass("Free Standard threshold met: Standard 0, Next day still 749");
    } else {
      fail(
        "free threshold Standard vs Next day",
        JSON.stringify({ freeStandard, freeNext }),
      );
    }

    expectNextDay(
      "next_day Mon 10:00 cutoff 15 → dispatch Mon, delivery Tue (single date)",
      atLondon("2026-12-21", 10),
      { dispatchBy: "2026-12-21", from: "2026-12-22", to: "2026-12-22" },
    );
    expectNextDay(
      "next_day Fri 16:00 → dispatch Mon, delivery Tue",
      atLondon("2026-12-18", 16),
      { dispatchBy: "2026-12-21", from: "2026-12-22", to: "2026-12-22" },
    );
    expectNextDay(
      "next_day dispatch day before Christmas 2026 skips the holiday",
      atLondon("2026-12-24", 10),
      { dispatchBy: "2026-12-24", from: "2026-12-29", to: "2026-12-29" },
    );

    const bstClock = londonClock(new Date("2026-07-13T13:00:00.000Z"));
    if (bstClock.ymd === "2026-07-13" && bstClock.hour === 14) {
      pass("BST: 13:00 UTC is 14:00 London");
    } else fail("BST clock", JSON.stringify(bstClock));
    expectNextDay(
      "BST Mon 14:00 London before cutoff → next_day dispatch Mon, delivery Tue",
      new Date("2026-07-13T13:00:00.000Z"),
      { dispatchBy: "2026-07-13", from: "2026-07-14", to: "2026-07-14" },
    );
    const gmtClock = londonClock(new Date("2026-01-12T14:00:00.000Z"));
    if (gmtClock.ymd === "2026-01-12" && gmtClock.hour === 14) {
      pass("GMT: 14:00 UTC is 14:00 London");
    } else fail("GMT clock", JSON.stringify(gmtClock));
    expectNextDay(
      "GMT Mon 14:00 London before cutoff → next_day dispatch Mon, delivery Tue",
      new Date("2026-01-12T14:00:00.000Z"),
      { dispatchBy: "2026-01-12", from: "2026-01-13", to: "2026-01-13" },
    );

    const mondayStd = liveServiceEstimate(
      weekday,
      "standard",
      atLondon("2026-12-21", 10),
    );
    const mondayNext = liveServiceEstimate(
      weekday,
      "next_day",
      atLondon("2026-12-21", 10),
    );
    const nextWindow = formatEstimateWindow(
      mondayNext.from,
      mondayNext.to,
      "en",
    );
    if (nextWindow === "Tue 22 Dec") {
      pass("Next day wording uses a single honest date, never tomorrow");
    } else fail("next day window label", nextWindow);

    const offSummary = buildDraftConfirmationText(
      [
        {
          productName: "Test Tea",
          variantLabel: null,
          quantity: 1,
          unitPricePence: 3000,
          sizeClass: "small",
        },
      ],
      3000,
      "en",
      shopOff,
      null,
      "small",
      mondayStd,
      mondayNext,
    );
    if (
      !/next working day|jour ouvré suivant/i.test(offSummary) &&
      offSummary.includes("Reply 1 for collection (free) or 2 for delivery")
    ) {
      pass("next_day_enabled false → no Next day line; numbering unchanged");
    } else fail("next day off summary", offSummary);

    const onSummaryEn = buildDraftConfirmationText(
      [
        {
          productName: "Test Tea",
          variantLabel: null,
          quantity: 1,
          unitPricePence: 3000,
          sizeClass: "small",
        },
      ],
      3000,
      "en",
      shopOn,
      null,
      "small",
      mondayStd,
      mondayNext,
    );
    const onSummaryFr = buildDraftConfirmationText(
      [
        {
          productName: "Test Tea",
          variantLabel: null,
          quantity: 1,
          unitPricePence: 3000,
          sizeClass: "small",
        },
      ],
      3000,
      "fr",
      shopOn,
      null,
      "small",
      mondayStd,
      mondayNext,
    );
    console.log("\n--- WhatsApp summary EN (all three options) ---\n" + onSummaryEn);
    console.log("\n--- WhatsApp summary FR (all three options) ---\n" + onSummaryFr + "\n");
    if (
      onSummaryEn.includes("1 Collect — free") &&
      onSummaryEn.includes("2 Standard delivery £4.49 — est. Wed 23 – Thu 24 Dec") &&
      onSummaryEn.includes("3 Next working day £7.49 — est. Tue 22 Dec") &&
      !/tomorrow/i.test(onSummaryEn)
    ) {
      pass("EN summary lists Collect, Standard, Next working day with prices and dates");
    } else fail("EN three-option summary", onSummaryEn);

    const frStd = formatEstimateWindow(mondayStd.from, mondayStd.to, "fr");
    const frNext = formatEstimateWindow(mondayNext.from, mondayNext.to, "fr");
    if (
      onSummaryFr.includes("1 Retrait — gratuit") &&
      onSummaryFr.includes(`2 Livraison standard £4.49 — est. ${frStd}`) &&
      onSummaryFr.includes(`3 Jour ouvré suivant £7.49 — est. ${frNext}`) &&
      !/demain/i.test(onSummaryFr)
    ) {
      pass("FR summary lists the three options with prices and dates");
    } else fail("FR three-option summary", onSummaryFr);

    const parseCases: Array<[string, "standard" | "next_day" | "collect"]> = [
      ["3", "next_day"],
      ["next day", "next_day"],
      ["lendemain", "next_day"],
      ["2", "standard"],
      ["standard", "standard"],
    ];
    let parseOk = true;
    for (const [raw, expected] of parseCases) {
      const got = detectDeliveryChoiceReply(raw, shopOn);
      const service =
        got?.method === "collect" ? "collect" : (got?.service ?? null);
      if (service !== expected) {
        parseOk = false;
        fail(`parse '${raw}'`, `got ${JSON.stringify(got)}`);
      }
    }
    if (parseOk) {
      pass('Reply parsing: "3"/"next day"/"lendemain" → next_day; "2"/"standard" → standard');
    }
    if (detectDeliveryChoiceReply("asdf qwerty", shopOn) === null) {
      pass("gibberish reply is unrecognised (re-ask path)");
    } else fail("gibberish parsed", JSON.stringify(detectDeliveryChoiceReply("asdf qwerty", shopOn)));

    const persistNext = orderDeliveryPersistFields({
      settings: shopOn,
      goodsTotalPence: 3000,
      sizeClass: "small",
      method: "delivery",
      service: "next_day",
    });
    if (
      persistNext.delivery_service === "next_day" &&
      persistNext.delivery_fee_pence === 749 &&
      persistNext.delivery_courier_cost_pence === 603
    ) {
      pass("persist fields: next_day service, price 749, courier 603");
    } else fail("persist next_day fields", JSON.stringify(persistNext));

    const persistFreeStd = orderDeliveryPersistFields({
      settings: shopFreeAt,
      goodsTotalPence: 5000,
      sizeClass: "small",
      method: "delivery",
      service: "standard",
    });
    const persistFreeNext = orderDeliveryPersistFields({
      settings: shopFreeAt,
      goodsTotalPence: 5000,
      sizeClass: "small",
      method: "delivery",
      service: "next_day",
    });
    if (
      persistFreeStd.delivery_fee_pence === 0 &&
      persistFreeNext.delivery_fee_pence === 749
    ) {
      pass("persist: free Standard fee 0; Next day still full price");
    } else {
      fail(
        "persist free threshold",
        JSON.stringify({ persistFreeStd, persistFreeNext }),
      );
    }

    const goods = 5000;
    const fee = 245;
    const freeStdDeduction = freeDeliveryCourierCostForPayout({
      method: "delivery",
      buyerDeliveryFeePence: 0,
      courierCostPence: 285,
      goodsTotalPence: goods,
      deliveryEnabled: true,
      freeThresholdPence: 4000,
      service: "standard",
    });
    const freeStdPayout = sellerTransferPence({
      goodsTotalPence: goods,
      goodsFeePence: fee,
      freeDeliveryCourierCostPence: freeStdDeduction,
    });
    if (freeStdDeduction === 285 && freeStdPayout === goods - fee - 285) {
      pass("Payout: free Standard order deducts the courier cost");
    } else {
      fail("payout free Standard", `deduction=${freeStdDeduction} payout=${freeStdPayout}`);
    }

    const nextDayDeduction = freeDeliveryCourierCostForPayout({
      method: "delivery",
      buyerDeliveryFeePence: 749,
      courierCostPence: 603,
      goodsTotalPence: goods,
      deliveryEnabled: true,
      freeThresholdPence: 4000,
      service: "next_day",
    });
    const nextDayPayout = sellerTransferPence({
      goodsTotalPence: goods,
      goodsFeePence: fee,
      freeDeliveryCourierCostPence: nextDayDeduction,
    });
    if (nextDayDeduction === 0 && nextDayPayout === goods - fee) {
      pass("Payout: Next day over free threshold deducts nothing; transfer goods−fee");
    } else {
      fail("payout Next day", `deduction=${nextDayDeduction} payout=${nextDayPayout}`);
    }

    const nextDayRefundReversal = refundSellerReversalPence({
      refundAmountPence: goods + 749,
      goodsTotalPence: goods,
      sellerTransferPence: nextDayPayout,
    });
    if (nextDayRefundReversal === nextDayPayout) {
      pass("Refund of a Next day order reverses the seller portion only");
    } else fail("Next day refund reversal", `got ${nextDayRefundReversal}`);

    const checkoutOpt = buildSingleCheckoutShippingOption({
      settings: shopOn,
      goodsTotalPence: 3000,
      method: "delivery",
      sizeClass: "small",
      lang: "en",
      service: "next_day",
      estimate: mondayNext,
    });
    const checkoutName =
      checkoutOpt?.shipping_rate_data &&
      "display_name" in checkoutOpt.shipping_rate_data
        ? checkoutOpt.shipping_rate_data.display_name
        : "";
    const checkoutAmount =
      checkoutOpt?.shipping_rate_data &&
      "fixed_amount" in checkoutOpt.shipping_rate_data
        ? checkoutOpt.shipping_rate_data.fixed_amount?.amount
        : null;
    if (
      checkoutName === "Next working day (est. Tue 22 Dec)" &&
      checkoutAmount === 749
    ) {
      pass("Checkout shows only the chosen Next day option with its estimate");
    } else fail("Checkout next day option", `${checkoutName} ${checkoutAmount}`);

    const webhookSrc = readFileSync(
      resolve(root, "src/lib/webhooks/handlers/stripe.ts"),
      "utf8",
    );
    const persistSrc = readFileSync(
      resolve(root, "src/lib/orders/persist-delivery-choice.ts"),
      "utf8",
    );
    if (
      webhookSrc.includes("persistOrderDeliveryEstimate") &&
      persistSrc.includes("liveServiceEstimate") &&
      persistSrc.includes("delivery_service")
    ) {
      pass("paid webhook recomputes the estimate from the order service");
    } else fail("webhook service estimate hook");

    const refundSrc = readFileSync(
      resolve(root, "src/lib/orders/refund-order.ts"),
      "utf8",
    );
    if (
      refundSrc.includes("refundSellerReversalPence") &&
      !refundSrc.includes("next_day")
    ) {
      pass("refund-order.ts unchanged for Next day (seller portion only)");
    } else fail("refund-order.ts unexpectedly mentions next_day");

    const ready = await columnsReady();
    if (!ready) {
      skipped.push(
        "DB draft persist, payout stored fields, paid webhook dates, collect default service, settings toggle, tracking page, WhatsApp re-ask until 20261220140000_next_day_option.sql is applied",
      );
      console.log(
        "SKIP  DB assertions until migration 20261220140000_next_day_option.sql is applied",
      );
    } else {
      shop = await createShop();

      const { data: savedOff } = await admin
        .from("businesses")
        .select("next_day_enabled")
        .eq("id", shop.businessId)
        .maybeSingle();
      if (savedOff?.next_day_enabled === false) {
        pass("settings default next_day_enabled is false");
      } else fail("default next_day_enabled", JSON.stringify(savedOff));

      const { error: toggleErr } = await admin
        .from("businesses")
        .update({ next_day_enabled: true })
        .eq("id", shop.businessId);
      const { data: savedOn } = await admin
        .from("businesses")
        .select("next_day_enabled")
        .eq("id", shop.businessId)
        .maybeSingle();
      if (!toggleErr && savedOn?.next_day_enabled === true) {
        pass("settings toggle saves next_day_enabled");
      } else fail("settings toggle save", toggleErr?.message ?? JSON.stringify(savedOn));

      const phone = `+4477009${String(Date.now()).slice(-6)}`;
      const { data: customer, error: cErr } = await admin
        .from("customers")
        .insert({
          business_id: shop.businessId,
          phone_e164: phone,
          name: "Next Day Buyer",
          preferred_language: "en",
        })
        .select("id")
        .single();
      if (cErr) throw cErr;

      const threadId = randomUUID();

      const { data: product, error: pErr } = await admin
        .from("products")
        .insert({
          business_id: shop.businessId,
          name: `ZZ Next Day Tea ${tag}`,
          price_pence: 3000,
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
          business_id: shop.businessId,
          label: "default",
          track_inventory: false,
          stock_quantity: 0,
          reserved_quantity: 0,
        })
        .select("id")
        .single();
      if (vErr) throw vErr;

      const { data: draft, error: dErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          thread_id: threadId,
          order_ref: `TF-ND-${tag}`.slice(0, 40),
          status: "PENDING_CONFIRMATION",
          total_pence: 3000,
          channel: "whatsapp",
          delivery_method: null,
          delivery_service: "standard",
        })
        .select("id, order_ref")
        .single();
      if (dErr) throw dErr;
      const { error: itemErr } = await admin.from("order_items").insert({
        order_id: draft.id,
        business_id: shop.businessId,
        product_variant_id: variant.id,
        quantity: 1,
        unit_price_pence: 3000,
      });
      if (itemErr) throw itemErr;

      const recorded = await recordDraftDeliveryChoice({
        supabase: admin,
        businessId: shop.businessId,
        customerId: customer.id as string,
        customerPhoneE164: phone,
        threadId,
        orderId: draft.id as string,
        goodsTotalPence: 3000,
        settings: shopOn,
        method: "delivery",
        service: "next_day",
        sizeClass: "small",
      });
      const { data: storedDraft } = await admin
        .from("orders")
        .select(
          "delivery_method, delivery_service, delivery_fee_pence, delivery_courier_cost_pence",
        )
        .eq("id", draft.id)
        .maybeSingle();
      if (
        recorded.handled &&
        storedDraft?.delivery_method === "delivery" &&
        storedDraft.delivery_service === "next_day" &&
        storedDraft.delivery_fee_pence === 749 &&
        storedDraft.delivery_courier_cost_pence === 603
      ) {
        pass("draft order stores delivery_service, price, courier cost");
      } else fail("draft persist", JSON.stringify(storedDraft));

      const unclear = await handleUnclearDeliveryChoice({
        supabase: admin,
        businessId: shop.businessId,
        customerId: customer.id as string,
        customerPhoneE164: phone,
        threadId,
        messageText: "asdf qwerty",
        orderRef: draft.order_ref as string,
        goodsTotalPence: 3000,
        settings: shopOn,
        orderId: draft.id as string,
      });
      const { data: lastMsg } = await admin
        .from("messages")
        .select("normalised_text")
        .eq("thread_id", threadId)
        .eq("direction", "outbound")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const reask = String(lastMsg?.normalised_text ?? "");
      if (
        unclear.action === "choice_ask_again" &&
        /please choose|veuillez choisir/i.test(reask)
      ) {
        pass("gibberish → polite re-ask");
      } else fail("gibberish re-ask", `${unclear.action} ${reask}`);

      const paidAt = atLondon("2026-12-21", 10);
      const { data: paidNext, error: paidErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          order_ref: `TF-NDP-${tag}`.slice(0, 40),
          status: "PAID",
          total_pence: 3000,
          channel: "whatsapp",
          delivery_method: "delivery",
          delivery_service: "next_day",
          delivery_fee_pence: 749,
          delivery_courier_cost_pence: 603,
        })
        .select("id, order_ref")
        .single();
      if (paidErr) throw paidErr;
      await persistOrderDeliveryEstimate(admin, paidNext.id as string, paidAt);
      const { data: paidStored } = await admin
        .from("orders")
        .select(
          "delivery_service, dispatch_by, estimated_delivery_from, estimated_delivery_to",
        )
        .eq("id", paidNext.id)
        .maybeSingle();
      if (
        paidStored?.delivery_service === "next_day" &&
        paidStored.dispatch_by === "2026-12-21" &&
        paidStored.estimated_delivery_from === "2026-12-22" &&
        paidStored.estimated_delivery_to === "2026-12-22"
      ) {
        pass("paid webhook stores delivery_service-based dates");
      } else fail("paid webhook next day dates", JSON.stringify(paidStored));

      const tracking = await fetchPublicTrackingOrder(
        paidNext.order_ref as string,
      );
      const trackingLine = t("tracking.delivery_service", "en", {
        service: t("delivery.service_next_day", "en"),
      });
      if (
        tracking?.deliveryService === "next_day" &&
        trackingLine === "Delivery: Next working day"
      ) {
        pass('tracking page shows "Next working day"');
      } else fail("tracking next day", JSON.stringify(tracking));

      const { data: collectOrder, error: colErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          order_ref: `TF-NDC-${tag}`.slice(0, 40),
          status: "PAID",
          total_pence: 3000,
          channel: "whatsapp",
          delivery_method: "collect",
          delivery_fee_pence: 0,
        })
        .select("id, delivery_service")
        .single();
      if (colErr) throw colErr;
      await persistOrderDeliveryEstimate(
        admin,
        collectOrder.id as string,
        paidAt,
      );
      const { data: collectStored } = await admin
        .from("orders")
        .select(
          "delivery_service, dispatch_by, estimated_delivery_from, estimated_delivery_to",
        )
        .eq("id", collectOrder.id)
        .maybeSingle();
      if (
        collectStored?.delivery_service === "standard" &&
        collectStored.dispatch_by == null &&
        collectStored.estimated_delivery_from == null &&
        collectStored.estimated_delivery_to == null
      ) {
        pass("collect order stores no dates and delivery_service stays standard");
      } else fail("collect persist", JSON.stringify(collectStored));

      const charge = deliveryChargePence(shopOn, 3000, "small", null, "next_day");
      if (charge === 749) pass("shop next day charge helper 749");
      else fail("charge helper", String(charge));

      const list = formatDeliveryChoiceList({
        settings: shopOn,
        goodsTotalPence: 3000,
        sizeClass: "small",
        lang: "en",
        standardEstimate: mondayStd,
        nextDayEstimate: mondayNext,
      });
      if (list.split("\n").length === 3) pass("choice list has three numbered lines");
      else fail("choice list", list);

      void largestParcelSize;
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(
      `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
    );
    if (skipped.length) {
      console.log(`Skipped: ${skipped.join("; ")}`);
    }
    console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("verify-next-day crashed:", err);
    exitCode = 1;
  } finally {
    if (shop) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
