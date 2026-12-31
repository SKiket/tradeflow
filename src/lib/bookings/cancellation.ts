export type CancelledBy = "buyer" | "seller" | "system";

export type RefundDecisionInput = {
  now: Date;
  startsAt: Date | string;
  status: string;
  paidPence: number;
  freeCancelHours: number;
  cancelledBy: CancelledBy;
};

export type RefundDecision = {
  refundPence: number;
  reason: string;
  cancellable: boolean;
};

const HOUR_MS = 60 * 60 * 1000;
const OPEN = new Set(["pending_payment", "confirmed"]);

function startMs(startsAt: Date | string): number {
  return startsAt instanceof Date ? startsAt.getTime() : Date.parse(startsAt);
}

/**
 * Pure cancellation refund rule.
 * Buyer free-cancel is inclusive to the second: cancelling exactly
 * freeCancelHours before starts_at still refunds. 0 hours means the buyer
 * never gets a free cancellation; the seller still refunds in full.
 */
export function refundDecision(input: RefundDecisionInput): RefundDecision {
  const paid = Math.max(0, Math.trunc(Number(input.paidPence) || 0));
  if (!OPEN.has(input.status)) {
    return { refundPence: 0, reason: "not_cancellable", cancellable: false };
  }

  if (input.cancelledBy === "seller" || input.cancelledBy === "system") {
    if (paid <= 0) {
      return { refundPence: 0, reason: "unpaid", cancellable: true };
    }
    return {
      refundPence: paid,
      reason: input.cancelledBy === "seller" ? "seller_full_refund" : "system_full_refund",
      cancellable: true,
    };
  }

  if (paid <= 0) {
    return { refundPence: 0, reason: "unpaid", cancellable: true };
  }

  const hours = Math.max(0, Math.trunc(Number(input.freeCancelHours) || 0));
  if (hours <= 0) {
    return { refundPence: 0, reason: "no_free_cancellation", cancellable: true };
  }

  const starts = startMs(input.startsAt);
  const cutoff = starts - hours * HOUR_MS;
  if (input.now.getTime() <= cutoff) {
    return { refundPence: paid, reason: "buyer_free_window", cancellable: true };
  }
  return { refundPence: 0, reason: "buyer_late", cancellable: true };
}

export function refundLine(refundPence: number, lang: "en" | "fr" = "en"): string {
  if (refundPence <= 0) return lang === "fr" ? "Aucun remboursement dû" : "No refund due";
  const amount = new Intl.NumberFormat(lang === "fr" ? "fr-GB" : "en-GB", {
    style: "currency",
    currency: "GBP",
  }).format(refundPence / 100);
  return lang === "fr" ? `Remboursement : ${amount}` : `Refund: ${amount}`;
}
