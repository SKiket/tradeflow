/**
 * Extra label cost when a seller packs a bigger package than planned
 * and picks a courier above the quoted cost plus Copalla's cushion.
 */
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";

import { findPaymentIntentTransferId } from "@/lib/orders/refund-order";
import { MAX_OVERSPEND_PENCE } from "@/lib/shipping/courier-rule";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export function extraPence(params: {
  asPlanned: boolean;
  labelPricePence: number;
  quotedCourierCostPence: number;
}): number {
  if (params.asPlanned) return 0;
  const price = Math.max(0, Math.floor(params.labelPricePence));
  const quoted = Math.max(0, Math.floor(params.quotedCourierCostPence));
  return Math.max(0, price - (quoted + MAX_OVERSPEND_PENCE));
}

export function isMissingSellerExtraColumn(message: string | undefined): boolean {
  return Boolean(message && /seller_extra_/i.test(message));
}

/** Orders that can be charged: fixed seller transfer, and the extra-cost columns exist. */
export async function sellerExtraChargeEnabled(
  supabase: SupabaseClient,
  orderId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("orders")
    .select("seller_transfer_pence, seller_extra_label_cost_pence")
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data) return false;
  return typeof data.seller_transfer_pence === "number";
}

export type SellerExtraRecoveryDeps = {
  findTransferId?: (paymentIntentId: string) => Promise<string | null>;
  retrieveTransfer?: (
    transferId: string,
  ) => Promise<{ amount: number; amount_reversed: number }>;
  createReversal?: (
    transferId: string,
    amount: number,
    idempotencyKey: string,
  ) => Promise<{ amount: number }>;
  captureMessage?: typeof Sentry.captureMessage;
};

/**
 * After dispatch, reverse the seller's extra label cost from their transfer.
 * Never throws: labels and dispatch stay even if the reversal fails.
 */
export async function recoverSellerExtraLabelCost(params: {
  orderId: string;
  extraPence: number;
  deps?: SellerExtraRecoveryDeps;
}): Promise<void> {
  const extra = Math.max(0, Math.floor(params.extraPence));
  if (extra <= 0) return;

  const admin = createAdminClient();
  const { data: order, error } = await admin
    .from("orders")
    .select(
      "id, order_ref, stripe_payment_intent_id, seller_transfer_pence, seller_extra_recovered_pence",
    )
    .eq("id", params.orderId)
    .maybeSingle();
  if (error) {
    if (!isMissingSellerExtraColumn(error.message)) {
      console.error("[seller-extra-cost] order lookup failed", {
        orderId: params.orderId,
        error: error.message,
      });
    }
    return;
  }
  if (!order || typeof order.seller_transfer_pence !== "number") return;
  if (
    typeof order.seller_extra_recovered_pence === "number" &&
    order.seller_extra_recovered_pence >= extra
  ) {
    return;
  }

  let recovered = 0;
  let recoveryError: string | null = null;
  try {
    const paymentIntentId =
      typeof order.stripe_payment_intent_id === "string"
        ? order.stripe_payment_intent_id
        : "";
    if (!paymentIntentId) throw new Error("Order has no PaymentIntent.");
    const transferId = params.deps?.findTransferId
      ? await params.deps.findTransferId(paymentIntentId)
      : await findPaymentIntentTransferId(getStripe(), paymentIntentId);
    if (!transferId) {
      throw new Error(`No transfer found on PaymentIntent ${paymentIntentId}`);
    }
    const transfer = params.deps?.retrieveTransfer
      ? await params.deps.retrieveTransfer(transferId)
      : await getStripe().transfers.retrieve(transferId);
    const reversible = Math.max(0, transfer.amount - transfer.amount_reversed);
    const amount = Math.min(extra, reversible);
    if (amount > 0) {
      const key = `label-extra:${params.orderId}`;
      const reversal = params.deps?.createReversal
        ? await params.deps.createReversal(transferId, amount, key)
        : await getStripe().transfers.createReversal(
            transferId,
            {
              amount,
              metadata: {
                order_id: params.orderId,
                order_ref: String(order.order_ref ?? ""),
                purpose: "seller_label_extra",
              },
            },
            { idempotencyKey: key },
          );
      recovered = Math.max(0, Math.floor(reversal.amount));
    }
    if (recovered < extra) {
      recoveryError = `Reversed ${recovered}p of ${extra}p; ${reversible}p was still reversible.`;
    }
  } catch (caught) {
    recoveryError = caught instanceof Error ? caught.message : String(caught);
  }

  const { error: saveError } = await admin
    .from("orders")
    .update({
      seller_extra_label_cost_pence: extra,
      seller_extra_recovered_pence: recovered,
      seller_extra_recovery_error: recoveryError,
    })
    .eq("id", params.orderId);
  if (saveError) {
    console.error("[seller-extra-cost] could not record extra label cost", {
      orderId: params.orderId,
      error: saveError.message,
    });
  }

  if (recoveryError) {
    console.error("[seller-extra-cost] extra label cost not fully recovered", {
      orderId: params.orderId,
      extraPence: extra,
      recoveredPence: recovered,
      error: recoveryError,
    });
    const capture =
      params.deps?.captureMessage ?? Sentry.captureMessage.bind(Sentry);
    capture("Seller extra label cost not fully recovered", {
      level: "warning",
      tags: { event: "seller_label_extra_recovery" },
      fingerprint: ["seller_label_extra_recovery"],
      extra: {
        orderId: params.orderId,
        extraPence: extra,
        recoveredPence: recovered,
        error: recoveryError,
      },
    });
  }
}
