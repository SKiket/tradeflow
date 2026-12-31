import type {
  BookingPaymentOverride,
  DepositType,
  PaymentMode,
} from "@/lib/bookings/types";

export type AmountDueNowInput = {
  pricePence: number;
  paymentMode: PaymentMode;
  depositType: DepositType;
  depositValue: number;
  customerOverride?: BookingPaymentOverride | null;
};

const DEFAULT_FULL_SERVICE_DEPOSIT_PERCENT = 30;

function roundHalfUpPence(value: number): number {
  return Math.round(value);
}

function clampDeposit(pricePence: number, depositPence: number): number {
  if (pricePence <= 0) return 0;
  const rounded = Math.max(0, roundHalfUpPence(depositPence));
  return Math.min(pricePence, Math.max(1, rounded));
}

export function depositFromSettings(
  pricePence: number,
  depositType: DepositType,
  depositValue: number,
): number {
  if (depositType === "percent") {
    return clampDeposit(pricePence, (pricePence * depositValue) / 100);
  }
  return clampDeposit(pricePence, depositValue);
}

/**
 * Amount due now for a booking, in integer pence.
 * Override full => full price.
 * Override deposit => the service deposit, or 30% when the service is full-mode.
 * No override => the service payment mode.
 */
export function amountDueNowPence(input: AmountDueNowInput): number {
  const pricePence = Math.max(0, Math.trunc(input.pricePence));
  if (pricePence === 0) return 0;

  const override = input.customerOverride ?? null;
  if (override === "full") return pricePence;

  if (override === "deposit") {
    if (input.paymentMode === "full") {
      return clampDeposit(
        pricePence,
        (pricePence * DEFAULT_FULL_SERVICE_DEPOSIT_PERCENT) / 100,
      );
    }
    return depositFromSettings(pricePence, input.depositType, input.depositValue);
  }

  if (input.paymentMode === "full") return pricePence;
  return depositFromSettings(pricePence, input.depositType, input.depositValue);
}
