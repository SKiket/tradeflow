/**
 * Step 32b — seller receives a fixed transfer from goods only.
 * Copalla keeps the platform fee and the buyer delivery fee.
 * On free-delivery orders the courier cost is deducted from the seller.
 */

/** True when shop free-delivery threshold makes delivery free for this goods total. */
export function isFreeDeliveryThresholdMet(
  goodsTotalPence: number,
  freeThresholdPence: number | null | undefined,
): boolean {
  if (freeThresholdPence === null || freeThresholdPence === undefined) {
    return false;
  }
  if (freeThresholdPence === 0) return true;
  return goodsTotalPence >= freeThresholdPence;
}

/**
 * Courier cost to deduct from the seller transfer.
 * - Collect: 0
 * - Paid delivery (buyer fee > 0): 0
 * - Free delivery (method delivery, buyer fee 0, threshold met): courier cost
 * - Storefront choice still open (method null): deduct when threshold met and
 *   delivery enabled (documented edge if buyer then picks collect).
 */
export function freeDeliveryCourierCostForPayout(params: {
  method: "collect" | "delivery" | null;
  buyerDeliveryFeePence: number;
  courierCostPence: number;
  goodsTotalPence: number;
  deliveryEnabled: boolean;
  freeThresholdPence: number | null;
  service?: "standard" | "next_day" | null;
}): number {
  const courier = Math.max(0, Math.floor(params.courierCostPence));
  if (courier <= 0) return 0;
  if (!params.deliveryEnabled) return 0;
  if (params.method === "collect") return 0;
  if (params.service === "next_day") return 0;

  if (
    !isFreeDeliveryThresholdMet(
      params.goodsTotalPence,
      params.freeThresholdPence,
    )
  ) {
    return 0;
  }

  if (params.method === "delivery") {
    if (params.buyerDeliveryFeePence > 0) return 0;
    return courier;
  }

  // method null — storefront multi-option at session creation
  return courier;
}

/**
 * Fixed amount transferred to the seller (Stripe transfer_data.amount).
 * sellerTransferPence = max(0, goods − goodsFee − freeDeliveryCourierCost)
 */
export function sellerTransferPence(params: {
  goodsTotalPence: number;
  goodsFeePence: number;
  freeDeliveryCourierCostPence: number;
}): number {
  const goods = Math.max(0, Math.floor(params.goodsTotalPence));
  const fee = Math.max(0, Math.floor(params.goodsFeePence));
  const courier = Math.max(0, Math.floor(params.freeDeliveryCourierCostPence));
  return Math.max(0, goods - fee - courier);
}

/**
 * Seller-side transfer reversal for a buyer refund (orders with seller_transfer_pence).
 * Goods portion of the refund reverses proportionally; delivery portion is borne by Copalla.
 *
 * goodsPortion = min(refundAmount, remaining goods not yet refunded)
 * reversal = round(goodsPortion / goodsTotal * sellerTransfer)
 */
export function refundSellerReversalPence(params: {
  refundAmountPence: number;
  goodsTotalPence: number;
  sellerTransferPence: number;
  /** Sum of prior succeeded/pending refund amounts on the order. */
  alreadyRefundedPence?: number;
  /** Already reversed for an extra label cost; taken off the transfer first. */
  sellerExtraRecoveredPence?: number;
}): number {
  const goods = Math.max(0, Math.floor(params.goodsTotalPence));
  const recovered = Math.max(0, Math.floor(params.sellerExtraRecoveredPence ?? 0));
  const transfer = Math.max(
    0,
    Math.floor(params.sellerTransferPence) - recovered,
  );
  const refund = Math.max(0, Math.floor(params.refundAmountPence));
  if (goods <= 0 || transfer <= 0 || refund <= 0) return 0;

  const already = Math.max(0, Math.floor(params.alreadyRefundedPence ?? 0));
  const priorGoodsRefunded = Math.min(already, goods);
  const remainingGoods = Math.max(0, goods - priorGoodsRefunded);
  const goodsPortion = Math.min(refund, remainingGoods);
  if (goodsPortion <= 0) return 0;

  return Math.round((goodsPortion / goods) * transfer);
}
