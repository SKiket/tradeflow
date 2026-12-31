import { depositFromSettings } from "@/lib/bookings/payment-due";

export type QuoteDepositType = "none" | "fixed" | "percent";

export type QuoteAmountDueInput = {
  totalPence: number;
  depositType: QuoteDepositType;
  depositValue: number;
};

/**
 * Amount due now for a quote, in integer pence.
 * none => 0. percent/fixed use the same round-half-up rules as booking deposits.
 * The deposit is never above the quote total.
 */
export function quoteAmountDueNowPence(input: QuoteAmountDueInput): number {
  const totalPence = Math.max(0, Math.trunc(input.totalPence));
  if (input.depositType === "none" || totalPence <= 0) return 0;
  if (input.depositType === "percent" || input.depositType === "fixed") {
    return depositFromSettings(totalPence, input.depositType, input.depositValue);
  }
  return 0;
}

export function quoteLineTotalPence(quantity: number, unitPricePence: number): number {
  const qty = Math.max(0, Math.trunc(quantity));
  const unit = Math.max(0, Math.trunc(unitPricePence));
  return qty * unit;
}

export function quoteTotalPence(
  lines: { quantity: number; unitPricePence: number }[],
): number {
  return lines.reduce(
    (sum, line) => sum + quoteLineTotalPence(line.quantity, line.unitPricePence),
    0,
  );
}
