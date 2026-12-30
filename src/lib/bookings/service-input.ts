import { poundsInputToPence } from "@/lib/inventory/cost-input";
import type { DepositType, PaymentMode } from "@/lib/bookings/types";

export type ServiceDraft = {
  name: string;
  description: string;
  durationMinutes: string;
  bufferMinutes: string;
  pricePounds: string;
  paymentMode: PaymentMode;
  depositType: DepositType;
  depositPercent: string;
  depositPounds: string;
};

export type ParsedService = {
  name: string;
  description: string | null;
  duration_minutes: number;
  buffer_minutes: number;
  price_pence: number;
  payment_mode: PaymentMode;
  deposit_type: DepositType;
  deposit_value: number;
};

export function parseServiceDraft(
  draft: ServiceDraft,
): { ok: true; value: ParsedService } | { ok: false; error: string } {
  const name = draft.name.trim();
  if (!name || name.length > 80) {
    return { ok: false, error: "Enter a service name of up to 80 characters." };
  }
  const description = draft.description.trim();
  if (description.length > 1000) {
    return { ok: false, error: "Description can be at most 1000 characters." };
  }
  const duration = Number(draft.durationMinutes);
  if (!Number.isInteger(duration) || duration < 5 || duration > 720) {
    return { ok: false, error: "Duration must be between 5 and 720 minutes." };
  }
  const buffer = draft.bufferMinutes.trim() === "" ? 0 : Number(draft.bufferMinutes);
  if (!Number.isInteger(buffer) || buffer < 0 || buffer > 240) {
    return { ok: false, error: "The gap after a booking must be between 0 and 240 minutes." };
  }
  const pricePence = poundsInputToPence(draft.pricePounds.trim() === "" ? "0" : draft.pricePounds);
  if (pricePence === null) {
    return { ok: false, error: "Enter a price in pounds, with up to 2 decimal places." };
  }

  if (pricePence === 0) {
    return {
      ok: true,
      value: {
        name,
        description: description || null,
        duration_minutes: duration,
        buffer_minutes: buffer,
        price_pence: 0,
        payment_mode: "full",
        deposit_type: "percent",
        deposit_value: 0,
      },
    };
  }

  if (draft.paymentMode === "full") {
    const depositValue =
      draft.depositType === "percent"
        ? Number(draft.depositPercent || "30")
        : poundsInputToPence(draft.depositPounds || "0") ?? 0;
    return {
      ok: true,
      value: {
        name,
        description: description || null,
        duration_minutes: duration,
        buffer_minutes: buffer,
        price_pence: pricePence,
        payment_mode: "full",
        deposit_type: draft.depositType,
        deposit_value:
          draft.depositType === "percent"
            ? Number.isInteger(depositValue) && depositValue >= 1 && depositValue <= 100
              ? depositValue
              : 30
            : depositValue >= 1
              ? depositValue
              : 1,
      },
    };
  }

  if (draft.depositType === "percent") {
    const percent = Number(draft.depositPercent);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
      return { ok: false, error: "Deposit percent must be a whole number from 1 to 100." };
    }
    return {
      ok: true,
      value: {
        name,
        description: description || null,
        duration_minutes: duration,
        buffer_minutes: buffer,
        price_pence: pricePence,
        payment_mode: "deposit",
        deposit_type: "percent",
        deposit_value: percent,
      },
    };
  }

  const depositPence = poundsInputToPence(draft.depositPounds);
  if (depositPence === null || depositPence < 1) {
    return { ok: false, error: "Enter a fixed deposit of at least £0.01." };
  }
  return {
    ok: true,
    value: {
      name,
      description: description || null,
      duration_minutes: duration,
      buffer_minutes: buffer,
      price_pence: pricePence,
      payment_mode: "deposit",
      deposit_type: "fixed",
      deposit_value: depositPence,
    },
  };
}
