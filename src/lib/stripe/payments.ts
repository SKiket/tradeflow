import type Stripe from "stripe";

import { getStripe } from "@/lib/stripe/client";

/**
 * Create a PaymentIntent as a destination charge to a seller's connected
 * account.
 *
 * The charge is created on the platform account and a fixed amount is routed
 * to the seller via `transfer_data.amount` (Step 32b). Prefer
 * `sellerTransferPence` over the legacy `applicationFeePence` field — Stripe
 * does not allow both.
 *
 * @see https://docs.stripe.com/connect/destination-charges
 */
export async function createDestinationPaymentIntent(params: {
  connectedAccountId: string;
  amountPence: number;
  currency?: string;
  /** Fixed pence transferred to the connected account (Step 32b). */
  sellerTransferPence?: number;
  /**
   * Legacy destination-charge application fee. Ignored when
   * sellerTransferPence is set.
   */
  applicationFeePence?: number;
  orderRef?: string;
}): Promise<Stripe.PaymentIntent> {
  const {
    connectedAccountId,
    amountPence,
    currency = "gbp",
    sellerTransferPence,
    applicationFeePence,
    orderRef,
  } = params;

  const useFixedTransfer =
    typeof sellerTransferPence === "number" &&
    Number.isFinite(sellerTransferPence);

  return getStripe().paymentIntents.create({
    amount: amountPence,
    currency,
    payment_method_types: ["card", "pay_by_bank"],
    transfer_data: {
      destination: connectedAccountId,
      ...(useFixedTransfer
        ? { amount: Math.max(0, Math.floor(sellerTransferPence)) }
        : {}),
    },
    ...(!useFixedTransfer && applicationFeePence !== undefined
      ? { application_fee_amount: applicationFeePence }
      : {}),
    ...(orderRef ? { metadata: { tradeflow_order_ref: orderRef } } : {}),
  });
}
