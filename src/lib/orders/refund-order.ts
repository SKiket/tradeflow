import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { orderHasOpenDispute } from "@/lib/disputes/open-disputes";
import { t } from "@/lib/i18n";
import { buyerFacingRefundReasonDisplay } from "@/lib/i18n/buyer-reason";
import { refundSellerReversalPence } from "@/lib/orders/seller-payout";
import {
  ORDER_STATUS,
  REFUNDABLE_STATUSES,
} from "@/lib/orders/status";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export type InitiateRefundOutcome =
  | {
      action: "refund_pending";
      orderId: string;
      orderRef: string;
      stripeRefundId: string;
      amountPence: number;
      priorStatus: string;
    }
  | { action: "invalid_status"; orderId: string; status: string }
  | { action: "amount_exceeds_refundable"; orderId: string; requested: number; refundable: number }
  | { action: "missing_payment_intent"; orderId: string }
  | { action: "refund_in_progress"; orderId: string }
  | { action: "dispute_open"; orderId: string };

export type ProcessRefundUpdatedOutcome =
  | { action: "succeeded"; orderId: string; stripeRefundId: string; alreadyProcessed: boolean }
  | { action: "failed"; orderId: string; stripeRefundId: string; revertedTo: string }
  | { action: "pending"; orderId: string; stripeRefundId: string }
  | { action: "skipped"; reason: string };

interface OrderRow {
  id: string;
  order_ref: string;
  business_id: string;
  customer_id: string;
  thread_id: string | null;
  status: string;
  total_pence: number;
  delivery_fee_pence: number;
  refunded_amount_pence: number;
  stripe_payment_intent_id: string | null;
  seller_transfer_pence: number | null;
}

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** Goods + delivery charged to the buyer (delivery is not in total_pence). */
export function buyerPaidTotalPence(
  order: Pick<OrderRow, "total_pence" | "delivery_fee_pence">,
): number {
  return Math.max(0, order.total_pence) + Math.max(0, order.delivery_fee_pence ?? 0);
}

function refundableAmount(order: OrderRow): number {
  return Math.max(0, buyerPaidTotalPence(order) - (order.refunded_amount_pence ?? 0));
}

/**
 * Owner-initiated refund: calls Stripe, sets REFUND_PENDING immediately.
 * Final status is determined by refund.updated webhook — not this call's response.
 *
 * Stock is intentionally NOT restocked; physical returns are out of scope.
 */
export async function initiateRefund(
  supabase: SupabaseClient,
  orderId: string,
  options?: { amountPence?: number; reason?: string },
): Promise<InitiateRefundOutcome> {
  const refundSelect =
    "id, order_ref, business_id, customer_id, thread_id, status, total_pence, delivery_fee_pence, refunded_amount_pence, stripe_payment_intent_id, seller_transfer_pence";
  let { data: order, error } = await supabase
    .from("orders")
    .select(`${refundSelect}, seller_extra_recovered_pence`)
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error && /seller_extra_/i.test(error.message)) {
    ({ data: order, error } = await supabase
      .from("orders")
      .select(refundSelect)
      .eq("id", orderId)
      .is("deleted_at", null)
      .maybeSingle());
  }

  if (error) throw new Error(error.message);
  if (!order) throw new Error("ORDER_NOT_FOUND");

  const row = {
    ...(order as OrderRow),
    delivery_fee_pence:
      typeof (order as OrderRow).delivery_fee_pence === "number"
        ? (order as OrderRow).delivery_fee_pence
        : 0,
    seller_transfer_pence:
      typeof (order as { seller_transfer_pence?: number | null })
        .seller_transfer_pence === "number"
        ? (order as { seller_transfer_pence: number }).seller_transfer_pence
        : null,
  };

  if (row.status === ORDER_STATUS.REFUND_PENDING) {
    return { action: "refund_in_progress", orderId };
  }

  const disputeOpen = await orderHasOpenDispute(supabase, {
    businessId: row.business_id,
    orderId,
  });
  if (disputeOpen) {
    return { action: "dispute_open", orderId };
  }

  if (!(REFUNDABLE_STATUSES as readonly string[]).includes(row.status)) {
    return { action: "invalid_status", orderId, status: row.status };
  }

  if (!row.stripe_payment_intent_id) {
    return { action: "missing_payment_intent", orderId };
  }

  const remaining = refundableAmount(row);
  const amountPence =
    options?.amountPence !== undefined && options.amountPence !== null
      ? Math.floor(options.amountPence)
      : remaining;

  if (amountPence <= 0) {
    return {
      action: "amount_exceeds_refundable",
      orderId,
      requested: amountPence,
      refundable: remaining,
    };
  }

  if (amountPence > remaining) {
    return {
      action: "amount_exceeds_refundable",
      orderId,
      requested: amountPence,
      refundable: remaining,
    };
  }

  const priorStatus = row.status;
  const reasonText = options?.reason?.trim() || null;
  const stripe = getStripe();
  const useFixedTransferPath = row.seller_transfer_pence != null;

  // Step 32b: fixed seller transfer — refund buyer without reverse_transfer /
  // refund_application_fee, then reverse only the goods portion of the transfer.
  // Legacy (seller_transfer_pence null): keep reverse_transfer + refund_application_fee.
  const stripeRefund = await stripe.refunds.create({
    payment_intent: row.stripe_payment_intent_id,
    amount: amountPence,
    ...(useFixedTransferPath
      ? {}
      : {
          reverse_transfer: true,
          refund_application_fee: true,
        }),
    reason: "requested_by_customer",
    metadata: {
      order_id: orderId,
      order_ref: row.order_ref,
      ...(reasonText ? { refund_reason: reasonText } : {}),
    },
  });

  let ledgerReason = reasonText;
  if (useFixedTransferPath) {
    const reversalPence = refundSellerReversalPence({
      refundAmountPence: amountPence,
      goodsTotalPence: row.total_pence,
      sellerTransferPence: row.seller_transfer_pence as number,
      alreadyRefundedPence: row.refunded_amount_pence ?? 0,
      sellerExtraRecoveredPence:
        typeof (order as { seller_extra_recovered_pence?: number })
          .seller_extra_recovered_pence === "number"
          ? (order as { seller_extra_recovered_pence: number })
              .seller_extra_recovered_pence
          : 0,
    });
    if (reversalPence > 0) {
      try {
        const transferId = await findPaymentIntentTransferId(
          stripe,
          row.stripe_payment_intent_id as string,
        );
        if (!transferId) {
          throw new Error(
            `No transfer found on PaymentIntent ${row.stripe_payment_intent_id}`,
          );
        }
        await stripe.transfers.createReversal(
          transferId,
          {
            amount: reversalPence,
            description: `Jelillow refund reversal ${row.order_ref}`,
            metadata: {
              order_id: orderId,
              order_ref: row.order_ref,
              stripe_refund_id: stripeRefund.id,
              purpose: "seller_transfer_refund_reversal",
            },
          },
          {
            idempotencyKey: `refund-reversal:${stripeRefund.id}`,
          },
        );
      } catch (caught) {
        const message =
          caught instanceof Error ? caught.message : String(caught);
        console.error("[orders/refund] transfer reversal FAILED after refund", {
          orderId,
          orderRef: row.order_ref,
          stripeRefundId: stripeRefund.id,
          reversalPence,
          error: message,
        });
        ledgerReason = [
          reasonText,
          `REVERSAL_FAILED:${message}`,
        ]
          .filter(Boolean)
          .join(" | ");
        // Record loudly in ledger below, then rethrow so the UI/API does not
        // look like a clean success when the seller clawback failed.
        const { error: failLedgerError } = await supabase
          .from("order_refunds")
          .insert({
            order_id: orderId,
            business_id: row.business_id,
            stripe_refund_id: stripeRefund.id,
            amount_pence: amountPence,
            status: "pending",
            reason: ledgerReason,
            prior_order_status: priorStatus,
          });
        if (failLedgerError) {
          console.error(
            "[orders/refund] ledger insert also failed after reversal error",
            failLedgerError.message,
          );
        }
        throw new Error(
          `Buyer refund ${stripeRefund.id} created but seller transfer reversal failed: ${message}`,
        );
      }
    }
  }

  // Mark open fraud warnings as refunded (seller-confirmed path only).
  await supabase
    .from("fraud_warnings")
    .update({
      status: "refunded",
      updated_at: new Date().toISOString(),
    })
    .eq("order_id", orderId)
    .eq("business_id", row.business_id)
    .eq("status", "open");

  const { error: ledgerError } = await supabase.from("order_refunds").insert({
    order_id: orderId,
    business_id: row.business_id,
    stripe_refund_id: stripeRefund.id,
    amount_pence: amountPence,
    status: "pending",
    reason: ledgerReason,
    prior_order_status: priorStatus,
  });

  if (ledgerError) {
    throw new Error(`Failed to record refund ledger: ${ledgerError.message}`);
  }

  const { error: updateError } = await supabase
    .from("orders")
    .update({ status: ORDER_STATUS.REFUND_PENDING })
    .eq("id", orderId)
    .in("status", [...REFUNDABLE_STATUSES]);

  if (updateError) {
    throw new Error(updateError.message);
  }

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: row.business_id,
    from_status: priorStatus,
    to_status: ORDER_STATUS.REFUND_PENDING,
  });

  return {
    action: "refund_pending",
    orderId,
    orderRef: row.order_ref,
    stripeRefundId: stripeRefund.id,
    amountPence,
    priorStatus,
  };
}

/**
 * Process refund.updated webhook — source of truth for final refund state.
 */
export async function processRefundUpdated(
  refund: Stripe.Refund,
): Promise<ProcessRefundUpdatedOutcome> {
  const supabase = createAdminClient();
  const paymentIntentId =
    typeof refund.payment_intent === "string"
      ? refund.payment_intent
      : refund.payment_intent?.id;

  if (!paymentIntentId) {
    return { action: "skipped", reason: "no_payment_intent" };
  }

  const { data: order } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, total_pence, delivery_fee_pence, refunded_amount_pence",
    )
    .eq("stripe_payment_intent_id", paymentIntentId)
    .maybeSingle();

  if (!order) {
    return { action: "skipped", reason: "order_not_found" };
  }

  const orderRow = {
    ...(order as OrderRow),
    delivery_fee_pence:
      typeof (order as { delivery_fee_pence?: number }).delivery_fee_pence ===
      "number"
        ? (order as { delivery_fee_pence: number }).delivery_fee_pence
        : 0,
  };

  const { data: ledger } = await supabase
    .from("order_refunds")
    .select("id, status, amount_pence, prior_order_status, reason")
    .eq("stripe_refund_id", refund.id)
    .maybeSingle();

  if (!ledger) {
    return { action: "skipped", reason: "refund_not_in_ledger" };
  }

  if (ledger.status === "succeeded" && refund.status === "succeeded") {
    return {
      action: "succeeded",
      orderId: order.id,
      stripeRefundId: refund.id,
      alreadyProcessed: true,
    };
  }

  if (refund.status === "pending") {
    await supabase
      .from("order_refunds")
      .update({ status: "pending" })
      .eq("stripe_refund_id", refund.id);
    return { action: "pending", orderId: order.id, stripeRefundId: refund.id };
  }

  if (refund.status === "failed" || refund.status === "canceled") {
    await supabase
      .from("order_refunds")
      .update({ status: "failed" })
      .eq("stripe_refund_id", refund.id);

    const revertTo = ledger.prior_order_status;
    const revertFrom =
      order.status === ORDER_STATUS.CANCELLED &&
      typeof ledger.reason === "string" &&
      ledger.reason.startsWith("collection_uncollected")
        ? ORDER_STATUS.CANCELLED
        : ORDER_STATUS.REFUND_PENDING;
    await supabase
      .from("orders")
      .update({ status: revertTo })
      .eq("id", order.id)
      .eq("status", revertFrom);

    await supabase.from("order_status_history").insert({
      order_id: order.id,
      business_id: order.business_id,
      from_status: revertFrom,
      to_status: revertTo,
    });

    await notifySellerRefundFailed(order.business_id, order.order_ref, refund.id);

    return {
      action: "failed",
      orderId: order.id,
      stripeRefundId: refund.id,
      revertedTo: revertTo,
    };
  }

  if (refund.status === "succeeded") {
    const newRefunded =
      (orderRow.refunded_amount_pence ?? 0) + ledger.amount_pence;
    // Full refund includes delivery_fee_pence (not part of total_pence / fee base).
    const fullyRefunded = newRefunded >= buyerPaidTotalPence(orderRow);
    const finalStatus =
      orderRow.status === ORDER_STATUS.CANCELLED && fullyRefunded
        ? ORDER_STATUS.CANCELLED
        : fullyRefunded
          ? ORDER_STATUS.REFUNDED
          : ORDER_STATUS.PARTIALLY_REFUNDED;

    await supabase
      .from("order_refunds")
      .update({ status: "succeeded" })
      .eq("stripe_refund_id", refund.id);

    await supabase
      .from("orders")
      .update({
        refunded_amount_pence: newRefunded,
        status: finalStatus,
      })
      .eq("id", orderRow.id);

    await supabase.from("order_status_history").insert({
      order_id: orderRow.id,
      business_id: orderRow.business_id,
      from_status:
        orderRow.status === ORDER_STATUS.CANCELLED
          ? ORDER_STATUS.CANCELLED
          : ORDER_STATUS.REFUND_PENDING,
      to_status: finalStatus,
    });

    await notifyBuyerRefundSucceeded({
      order: orderRow,
      amountPence: ledger.amount_pence,
      reason: ledger.reason,
      isFullRefund: fullyRefunded,
    });

    return {
      action: "succeeded",
      orderId: orderRow.id,
      stripeRefundId: refund.id,
      alreadyProcessed: false,
    };
  }

  return { action: "skipped", reason: `status_${refund.status}` };
}

/** Latest charge transfer id for a destination-charge PaymentIntent. */
export async function findPaymentIntentTransferId(
  stripe: Stripe,
  paymentIntentId: string,
): Promise<string | null> {
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ["latest_charge.transfer"],
  });
  const chargeRaw = pi.latest_charge;
  const charge =
    chargeRaw && typeof chargeRaw === "object" ? chargeRaw : null;
  if (!charge) return null;

  const transferField = charge.transfer;
  if (typeof transferField === "string" && transferField) {
    return transferField;
  }
  if (transferField && typeof transferField === "object" && transferField.id) {
    return transferField.id;
  }

  // Fallback: list transfers tied to this charge.
  const transfers = await stripe.transfers.list({
    transfer_group: charge.transfer_group ?? undefined,
    limit: 10,
  });
  const match = transfers.data.find(
    (t) => t.source_transaction === charge.id,
  );
  return match?.id ?? null;
}

async function notifyBuyerRefundSucceeded(params: {
  order: OrderRow;
  amountPence: number;
  reason: string | null;
  isFullRefund: boolean;
}): Promise<void> {
  const admin = createAdminClient();
  const { data: customer } = await admin
    .from("customers")
    .select("phone_e164")
    .eq("id", params.order.customer_id)
    .maybeSingle();

  if (!customer?.phone_e164) return;

  const { data: langRow } = await admin
    .from("customers")
    .select("preferred_language")
    .eq("id", params.order.customer_id)
    .maybeSingle();

  await sendWhatsAppMessage({
    businessId: params.order.business_id,
    toPhoneE164: customer.phone_e164,
    text: buildBuyerRefundMessage({
      orderRef: params.order.order_ref,
      amountPence: params.amountPence,
      reason: params.reason,
      isFullRefund: params.isFullRefund,
      lang: (langRow?.preferred_language as string | null) ?? null,
    }),
    threadId: params.order.thread_id,
    customerId: params.order.customer_id,
    supabase: admin,
    template: {
      key: "refund_processed",
      variables: {
        amount: formatPence(params.amountPence),
        orderRef: params.order.order_ref,
      },
    },
  });
}

async function notifySellerRefundFailed(
  businessId: string,
  orderRef: string,
  stripeRefundId: string,
): Promise<void> {
  const admin = createAdminClient();
  const { data: business } = await admin
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", businessId)
    .maybeSingle();

  if (!business?.seller_whatsapp_phone_e164) {
    console.warn("[orders/refund] seller notify skipped — no seller_whatsapp_phone_e164", {
      businessId,
    });
    return;
  }

  const sellerLang = await getBusinessSellerLanguage(admin, businessId);

  await sendWhatsAppMessage({
    businessId,
    toPhoneE164: business.seller_whatsapp_phone_e164,
    text: [
      `Refund failed for order ${orderRef} (${stripeRefundId}).`,
      "Please check your Stripe dashboard and retry or handle manually.",
    ].join(" "),
    supabase: admin,
    audience: "seller",
    templateLanguage: sellerLang,
    template: {
      key: "seller_refund_failed",
      variables: { ref: orderRef },
    },
  });
}

/** Exported for tests — buyer refund notification text builder. */
export function buildBuyerRefundMessage(params: {
  orderRef: string;
  amountPence: number;
  reason: string | null;
  isFullRefund: boolean;
  lang?: string | null;
}): string {
  const amount = formatPence(params.amountPence);
  const lines = [
    params.isFullRefund
      ? t("refund.full", params.lang, {
          amount,
          orderRef: params.orderRef,
        })
      : t("refund.partial", params.lang, {
          amount,
          orderRef: params.orderRef,
        }),
  ];
  const displayReason = buyerFacingRefundReasonDisplay(
    params.reason,
    params.lang,
  );
  if (displayReason) {
    lines.push(t("refund.reason", params.lang, { reason: displayReason }));
  }
  lines.push("", t("refund.timing", params.lang));
  return lines.join("\n");
}
