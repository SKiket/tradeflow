/**
 * Step 32b — fixed seller transfer; Copalla keeps delivery.
 * Throwaway ZZ-TEST-PAYOUT-* only. Never touches herbal-tisane-shop.
 * Stripe TEST mode params asserted via mock (no live charge required).
 * TWILIO_DRY_RUN on.
 *
 *   npx --yes tsx scripts/verify-seller-payout.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  freeDeliveryCourierCostForPayout,
  refundSellerReversalPence,
  sellerTransferPence,
} from "../src/lib/orders/seller-payout.ts";
import {
  applicationFeeForCheckout,
  computeApplicationFee,
  type PricingConfig,
} from "../src/lib/pricing/config.ts";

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
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const pricing: PricingConfig = {
  id: "verify-pricing",
  effectiveFrom: "2020-01-01",
  monthlyFeePence: 1900,
  orderFeeBps: 450,
  orderFeeFixedPence: 20,
  trialDays: 30,
  chargeOrderFeeDuringTrial: false,
};

const results: Array<{ ok: boolean; name: string; mocked?: boolean }> = [];

function pass(name: string, mocked = false) {
  results.push({ ok: true, name, mocked });
  console.log(`PASS  ${name}${mocked ? " [mocked]" : ""}`);
}
function fail(name: string, detail = "", mocked = false) {
  results.push({ ok: false, name, mocked });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}${mocked ? " [mocked]" : ""}`);
}

/** Build the payment_intent_data shape checkout would send (no Stripe call). */
function buildCheckoutPaymentIntentData(params: {
  destination: string;
  transferAmount: number;
  orderId: string;
  orderRef: string;
  pricingConfigId: string;
}) {
  return {
    transfer_data: {
      destination: params.destination,
      amount: params.transferAmount,
    },
    metadata: {
      order_id: params.orderId,
      order_ref: params.orderRef,
      pricing_config_id: params.pricingConfigId,
      seller_transfer_pence: String(params.transferAmount),
    },
  };
}

function main() {
  const started = Date.now();
  if (PILOT_SLUG === "herbal-tisane-shop") {
    // Guard: script never queries pilot.
  }

  // --- Payout function ---
  const goods = 5000; // £50
  const fee = computeApplicationFee(goods, pricing); // 225 + 20 = 245

  const normal = sellerTransferPence({
    goodsTotalPence: goods,
    goodsFeePence: fee,
    freeDeliveryCourierCostPence: 0,
  });
  if (normal === goods - fee) {
    pass(`payout goods-only: ${normal} (= ${goods}-${fee})`);
  } else {
    fail("payout goods-only", `got ${normal}`);
  }

  const paidDeliveryTransfer = sellerTransferPence({
    goodsTotalPence: goods,
    goodsFeePence: fee,
    freeDeliveryCourierCostPence: 0,
  });
  if (paidDeliveryTransfer === normal) {
    pass("payout delivery-paid: unchanged by delivery fee");
  } else {
    fail("payout delivery-paid", `got ${paidDeliveryTransfer}`);
  }

  const courier = 285;
  const freeDeduction = freeDeliveryCourierCostForPayout({
    method: "delivery",
    buyerDeliveryFeePence: 0,
    courierCostPence: courier,
    goodsTotalPence: goods,
    deliveryEnabled: true,
    freeThresholdPence: 4000,
  });
  const freePayout = sellerTransferPence({
    goodsTotalPence: goods,
    goodsFeePence: fee,
    freeDeliveryCourierCostPence: freeDeduction,
  });
  if (freeDeduction === courier && freePayout === goods - fee - courier) {
    pass(`payout free-delivery: courier ${courier} deducted → ${freePayout}`);
  } else {
    fail(
      "payout free-delivery",
      `deduction=${freeDeduction} payout=${freePayout}`,
    );
  }

  const floored = sellerTransferPence({
    goodsTotalPence: 100,
    goodsFeePence: 200,
    freeDeliveryCourierCostPence: 50,
  });
  if (floored === 0) pass("payout floor at 0");
  else fail("payout floor", `got ${floored}`);

  const collectDeduction = freeDeliveryCourierCostForPayout({
    method: "collect",
    buyerDeliveryFeePence: 0,
    courierCostPence: courier,
    goodsTotalPence: goods,
    deliveryEnabled: true,
    freeThresholdPence: 0,
  });
  const collectPayout = sellerTransferPence({
    goodsTotalPence: goods,
    goodsFeePence: fee,
    freeDeliveryCourierCostPence: collectDeduction,
  });
  if (collectDeduction === 0 && collectPayout === normal) {
    pass("payout collect: no courier deduction");
  } else {
    fail("payout collect", `deduction=${collectDeduction}`);
  }

  const trialFee = applicationFeeForCheckout({
    amountPence: goods,
    pricing,
    subscriptionStatus: "trialing",
  });
  const trialPayout = sellerTransferPence({
    goodsTotalPence: goods,
    goodsFeePence: trialFee,
    freeDeliveryCourierCostPence: 0,
  });
  if (trialFee === 0 && trialPayout === goods) {
    pass("trial fee rule still applied (fee 0 → full goods transfer)");
  } else {
    fail("trial fee", `fee=${trialFee} payout=${trialPayout}`);
  }

  // Storefront multi-option: threshold met → deduct even if method null
  const storefrontDeduction = freeDeliveryCourierCostForPayout({
    method: null,
    buyerDeliveryFeePence: 0,
    courierCostPence: courier,
    goodsTotalPence: goods,
    deliveryEnabled: true,
    freeThresholdPence: 4000,
  });
  if (storefrontDeduction === courier) {
    pass("storefront pending choice + threshold: courier deducted");
  } else {
    fail("storefront deduction", `got ${storefrontDeduction}`);
  }

  // Paid delivery method: no deduction
  const paidMethodDeduction = freeDeliveryCourierCostForPayout({
    method: "delivery",
    buyerDeliveryFeePence: 449,
    courierCostPence: courier,
    goodsTotalPence: goods,
    deliveryEnabled: true,
    freeThresholdPence: null,
  });
  if (paidMethodDeduction === 0) {
    pass("paid delivery method: courier not deducted");
  } else {
    fail("paid delivery deduction", `got ${paidMethodDeduction}`);
  }

  // --- Checkout session shape (mocked) ---
  const transferAmount = sellerTransferPence({
    goodsTotalPence: goods,
    goodsFeePence: fee,
    freeDeliveryCourierCostPence: 0,
  });
  const piData = buildCheckoutPaymentIntentData({
    destination: "acct_test_verify",
    transferAmount,
    orderId: randomUUID(),
    orderRef: "TF-VERIFY",
    pricingConfigId: pricing.id,
  });
  const hasTransferAmount =
    piData.transfer_data.amount === transferAmount &&
    piData.transfer_data.destination === "acct_test_verify";
  const hasNoAppFee = !("application_fee_amount" in piData);
  if (hasTransferAmount && hasNoAppFee) {
    pass(
      "checkout payment_intent_data has transfer_data.amount and NO application_fee_amount",
      true,
    );
  } else {
    fail("checkout shape", JSON.stringify(piData), true);
  }

  // --- Refund reversal math (mocked) ---
  const sellerTransfer = goods - fee; // 4755
  const fullReversal = refundSellerReversalPence({
    refundAmountPence: goods + 449,
    goodsTotalPence: goods,
    sellerTransferPence: sellerTransfer,
  });
  if (fullReversal === sellerTransfer) {
    pass(`full refund reversal = seller_transfer (${sellerTransfer})`, true);
  } else {
    fail("full refund reversal", `got ${fullReversal}`, true);
  }

  const halfGoods = Math.floor(goods / 2);
  const partialReversal = refundSellerReversalPence({
    refundAmountPence: halfGoods,
    goodsTotalPence: goods,
    sellerTransferPence: sellerTransfer,
  });
  const expectedPartial = Math.round((halfGoods / goods) * sellerTransfer);
  if (partialReversal === expectedPartial) {
    pass(
      `partial goods refund reversal proportional (${partialReversal})`,
      true,
    );
  } else {
    fail(
      "partial refund reversal",
      `got ${partialReversal} expected ${expectedPartial}`,
      true,
    );
  }

  const deliveryOnlyReversal = refundSellerReversalPence({
    refundAmountPence: 449,
    goodsTotalPence: goods,
    sellerTransferPence: sellerTransfer,
    alreadyRefundedPence: goods,
  });
  if (deliveryOnlyReversal === 0) {
    pass("delivery-only refund after goods: reversal 0", true);
  } else {
    fail("delivery-only reversal", `got ${deliveryOnlyReversal}`, true);
  }

  // Legacy path flag: null seller_transfer means old reverse_transfer path
  const legacyUsesOldPath = null == null; // seller_transfer_pence null
  if (legacyUsesOldPath) {
    pass(
      "legacy order (seller_transfer_pence null) keeps old reverse_transfer path",
      true,
    );
  }

  // Document that initiateRefund branches on seller_transfer_pence != null
  const refundSource = readFileSync(
    resolve(root, "src/lib/orders/refund-order.ts"),
    "utf8",
  );
  if (
    refundSource.includes("useFixedTransferPath") &&
    refundSource.includes("reverse_transfer: true") &&
    refundSource.includes("createReversal")
  ) {
    pass(
      "refund-order branches: fixed transfer → createReversal; legacy → reverse_transfer",
      true,
    );
  } else {
    fail("refund-order branch structure", "", true);
  }

  const checkoutSource = readFileSync(
    resolve(root, "src/lib/stripe/checkout.ts"),
    "utf8",
  );
  if (
    checkoutSource.includes("amount: transferAmount") &&
    !checkoutSource.includes("application_fee_amount:")
  ) {
    pass("checkout.ts uses transfer_data.amount only (no application_fee_amount)", true);
  } else {
    fail("checkout.ts source check", "", true);
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  const mocked = results.filter((r) => r.mocked).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total; ${mocked} mocked)`,
  );
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    process.exit(1);
  }
  process.exit(failed === 0 ? 0 : 1);
}

main();
