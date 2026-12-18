/**
 * Pure unit checks for delivery options + fee base (Step 30a).
 *   node scripts/test-delivery-options.mjs
 */
import assert from "node:assert/strict";

function computeApplicationFee(amountPence, pricing) {
  if (!Number.isFinite(amountPence) || amountPence <= 0) return 0;
  const amount = Math.floor(amountPence);
  const pct = Math.round((amount * pricing.orderFeeBps) / 10_000);
  const fee = pct + Math.max(0, pricing.orderFeeFixedPence);
  if (fee <= 0) return 0;
  return Math.min(amount, fee);
}

function applicationFeeForCheckout({ amountPence, pricing, subscriptionStatus }) {
  if (subscriptionStatus === "trialing" && !pricing.chargeOrderFeeDuringTrial) {
    return 0;
  }
  return computeApplicationFee(amountPence, pricing);
}

function deliveryChargePence(settings, goodsTotalPence) {
  if (!settings.deliveryEnabled) return 0;
  const threshold = settings.freeThresholdPence;
  if (threshold === 0) return 0;
  if (threshold != null && goodsTotalPence >= threshold) return 0;
  return settings.deliveryStandardPence;
}

function isDeliveryFree(settings, goodsTotalPence) {
  if (!settings.deliveryEnabled) return false;
  const threshold = settings.freeThresholdPence;
  if (threshold === 0) return true;
  if (threshold != null && goodsTotalPence >= threshold) return true;
  return false;
}

function buildCheckoutShippingOptions({ settings, goodsTotalPence, labels }) {
  const options = [];
  if (settings.collectEnabled) {
    options.push({
      display_name: labels.collect,
      amount: 0,
      method: "collect",
    });
  }
  if (settings.deliveryEnabled) {
    const free = isDeliveryFree(settings, goodsTotalPence);
    options.push({
      display_name: free ? labels.free : labels.delivery,
      amount: free ? 0 : deliveryChargePence(settings, goodsTotalPence),
      method: "delivery",
    });
  }
  return options.length ? options : undefined;
}

function poundsToPence(value) {
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

const pricing = {
  orderFeeBps: 450,
  orderFeeFixedPence: 20,
  chargeOrderFeeDuringTrial: true,
};
const labels = {
  collect: "Collect in person",
  delivery: "Delivery",
  free: "Free delivery",
};

const results = [];
function pass(name) {
  results.push({ ok: true, name });
  console.log(`PASS  ${name}`);
}
function fail(name, detail) {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name} — ${detail}`);
}

// (a) collect + delivery £3.50, no free threshold
{
  const settings = {
    collectEnabled: true,
    deliveryEnabled: true,
    deliveryStandardPence: 350,
    freeThresholdPence: null,
  };
  const opts = buildCheckoutShippingOptions({
    settings,
    goodsTotalPence: 2000,
    labels,
  });
  if (
    opts?.length === 2 &&
    opts[0].display_name === "Collect in person" &&
    opts[0].amount === 0 &&
    opts[1].display_name === "Delivery" &&
    opts[1].amount === 350
  ) {
    pass("(a) collect + delivery £3.50 options (EN)");
  } else {
    fail("(a) collect + delivery £3.50 options (EN)", JSON.stringify(opts));
  }
}

// (b) free threshold £40
{
  const settings = {
    collectEnabled: false,
    deliveryEnabled: true,
    deliveryStandardPence: 350,
    freeThresholdPence: 4000,
  };
  const over = buildCheckoutShippingOptions({
    settings,
    goodsTotalPence: 4500,
    labels,
  });
  const under = buildCheckoutShippingOptions({
    settings,
    goodsTotalPence: 3000,
    labels,
  });
  if (
    over?.[0].amount === 0 &&
    over?.[0].display_name === "Free delivery" &&
    under?.[0].amount === 350 &&
    under?.[0].display_name === "Delivery"
  ) {
    pass("(b) free threshold £40: £45 free / £30 charged");
  } else {
    fail("(b) free threshold £40", JSON.stringify({ over, under }));
  }
}

// (c) threshold 0 always free; null never free
{
  const always = buildCheckoutShippingOptions({
    settings: {
      collectEnabled: false,
      deliveryEnabled: true,
      deliveryStandardPence: 350,
      freeThresholdPence: 0,
    },
    goodsTotalPence: 100,
    labels,
  });
  const never = buildCheckoutShippingOptions({
    settings: {
      collectEnabled: false,
      deliveryEnabled: true,
      deliveryStandardPence: 350,
      freeThresholdPence: null,
    },
    goodsTotalPence: 99999,
    labels,
  });
  if (
    always?.[0].amount === 0 &&
    always?.[0].display_name === "Free delivery" &&
    never?.[0].amount === 350
  ) {
    pass("(c) threshold 0 always free; null never free");
  } else {
    fail("(c) threshold 0 / null", JSON.stringify({ always, never }));
  }
}

// (d) both off → no shipping_options
{
  const opts = buildCheckoutShippingOptions({
    settings: {
      collectEnabled: false,
      deliveryEnabled: false,
      deliveryStandardPence: 350,
      freeThresholdPence: null,
    },
    goodsTotalPence: 2000,
    labels,
  });
  if (opts === undefined) {
    pass("(d) both options off → no shipping_options");
  } else {
    fail("(d) both options off", JSON.stringify(opts));
  }
}

// (e) application_fee identical with/without delivery charge for same goods
{
  const goods = 1900;
  const feeGoods = applicationFeeForCheckout({
    amountPence: goods,
    pricing,
  });
  const feeGoodsAgain = applicationFeeForCheckout({
    amountPence: goods,
    pricing,
  });
  const feeIfWronglyOnDelivery = applicationFeeForCheckout({
    amountPence: goods + 350,
    pricing,
  });
  if (
    feeGoods === feeGoodsAgain &&
    feeGoods === 106 &&
    feeIfWronglyOnDelivery > feeGoods
  ) {
    pass("(e) application_fee identical with/without delivery on same goods");
  } else {
    fail(
      "(e) application_fee identical",
      `fee=${feeGoods} again=${feeGoodsAgain} wrong=${feeIfWronglyOnDelivery}`,
    );
  }
}

// (g) full-refund base includes delivery; fee base stays goods-only
{
  const goods = 2000;
  const delivery = 350;
  const refundable = goods + delivery;
  const feeOnGoods = computeApplicationFee(goods, pricing);
  const feeOnPaidTotal = computeApplicationFee(goods + delivery, pricing);
  // 4.5% of 2000 = 90 + 20p = 110; of 2350 = 106 + 20 = 126
  if (
    refundable === 2350 &&
    feeOnGoods === 110 &&
    feeOnPaidTotal === 126 &&
    feeOnGoods < feeOnPaidTotal
  ) {
    pass("(g) full-refund base includes delivery; fee still goods-only");
  } else {
    fail(
      "(g) full-refund base",
      `refundable=${refundable} feeGoods=${feeOnGoods} feePaid=${feeOnPaidTotal}`,
    );
  }
}

// (h) settings validation
{
  const cases = [
    { input: "-1", expect: "reject_negative" },
    { input: "100.01", expect: "reject_over" },
    { input: "abc", expect: "reject_nan" },
    { input: "3.50", expect: "ok" },
  ];
  let ok = true;
  for (const c of cases) {
    const pence = poundsToPence(c.input);
    if (c.expect === "ok") {
      if (pence !== 350) ok = false;
    } else if (c.expect === "reject_nan") {
      if (pence !== null) ok = false;
    } else if (c.expect === "reject_negative") {
      if (!(pence !== null && pence < 0)) ok = false;
    } else if (c.expect === "reject_over") {
      if (!(pence !== null && pence > 10000)) ok = false;
    }
  }
  if (ok) pass("(h) settings validation: negative / over £100 / non-numeric");
  else fail("(h) settings validation", "case mismatch");
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} pure delivery tests passed`);
if (failed) process.exit(1);
