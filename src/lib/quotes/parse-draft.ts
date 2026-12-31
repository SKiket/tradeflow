import { poundsInputToPence } from "@/lib/inventory/cost-input";
import { quoteTotalPence, type QuoteDepositType } from "@/lib/quotes/amount-due";
import {
  isQuoteValidDays,
  type QuoteDraftInput,
  type QuoteLineInput,
} from "@/lib/quotes/types";
import { parseBuyerPhone } from "@/lib/storefront/phone";

export type ParsedQuoteDraft = {
  customerId: string | null;
  buyerName: string;
  buyerPhoneE164: string;
  buyerLang: "en" | "fr";
  title: string;
  notes: string | null;
  durationMinutes: number;
  depositType: QuoteDepositType;
  depositValue: number;
  validDays: 7 | 14 | 30;
  totalPence: number;
  lines: QuoteLineInput[];
};

export function parseQuoteDraft(
  input: QuoteDraftInput,
): { ok: true; value: ParsedQuoteDraft } | { ok: false; error: string } {
  const title = input.title.trim();
  if (!title || title.length > 80) {
    return { ok: false, error: "Enter a title of up to 80 characters." };
  }
  const buyerName = input.buyerName.trim();
  if (!buyerName || buyerName.length > 80) {
    return { ok: false, error: "Enter the customer name." };
  }
  const phone = parseBuyerPhone(input.buyerPhone);
  if (!phone.ok) return { ok: false, error: phone.error };
  const notes = (input.notes ?? "").trim();
  if (notes.length > 500) {
    return { ok: false, error: "Notes can be at most 500 characters." };
  }
  const duration = Math.trunc(Number(input.durationMinutes));
  if (!Number.isInteger(duration) || duration < 5 || duration > 720) {
    return { ok: false, error: "Job duration must be between 5 and 720 minutes." };
  }
  if (!isQuoteValidDays(Number(input.validDays))) {
    return { ok: false, error: "Choose 7, 14 or 30 days of validity." };
  }

  const lines: QuoteLineInput[] = [];
  for (const line of input.lines) {
    const description = line.description.trim();
    if (!description) continue;
    if (description.length > 120) {
      return { ok: false, error: "Each line description can be at most 120 characters." };
    }
    const quantity = Math.trunc(Number(line.quantity));
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      return { ok: false, error: "Each quantity must be between 1 and 999." };
    }
    const unit = Math.trunc(Number(line.unitPricePence));
    if (!Number.isInteger(unit) || unit < 0) {
      return { ok: false, error: "Each unit price must be zero or more." };
    }
    lines.push({ description, quantity, unitPricePence: unit });
  }
  if (lines.length === 0) {
    return { ok: false, error: "Add at least one line." };
  }

  const totalPence = quoteTotalPence(lines);
  let depositType = input.depositType;
  let depositValue = Math.trunc(Number(input.depositValue));
  if (depositType === "none") {
    depositValue = 0;
  } else if (depositType === "percent") {
    if (!Number.isInteger(depositValue) || depositValue < 1 || depositValue > 100) {
      return { ok: false, error: "Deposit percent must be between 1 and 100." };
    }
  } else if (depositType === "fixed") {
    if (!Number.isInteger(depositValue) || depositValue < 1 || depositValue > totalPence) {
      return { ok: false, error: "Fixed deposit must be at least 1p and no more than the total." };
    }
  } else {
    return { ok: false, error: "Choose no deposit, a fixed amount, or a percent." };
  }

  return {
    ok: true,
    value: {
      customerId: input.customerId?.trim() || null,
      buyerName,
      buyerPhoneE164: phone.e164,
      buyerLang: input.buyerLang === "fr" ? "fr" : "en",
      title,
      notes: notes || null,
      durationMinutes: duration,
      depositType,
      depositValue,
      validDays: Number(input.validDays) as 7 | 14 | 30,
      totalPence,
      lines,
    },
  };
}

export function poundsToPenceOrZero(raw: string): number | null {
  if (!raw.trim()) return 0;
  return poundsInputToPence(raw);
}
