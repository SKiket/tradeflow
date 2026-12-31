import type { QuoteDepositType } from "@/lib/quotes/amount-due";

export const QUOTE_STATUSES = [
  "draft",
  "sent",
  "booked",
  "declined",
  "expired",
  "void",
  "cancelled",
] as const;

export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const QUOTE_VALID_DAYS = [7, 14, 30] as const;
export type QuoteValidDays = (typeof QUOTE_VALID_DAYS)[number];

export type QuoteLineInput = {
  description: string;
  quantity: number;
  unitPricePence: number;
};

export type QuoteDraftInput = {
  customerId?: string | null;
  buyerName: string;
  buyerPhone: string;
  buyerLang?: "en" | "fr";
  title: string;
  notes?: string | null;
  durationMinutes: number;
  depositType: QuoteDepositType;
  depositValue: number;
  validDays: number;
  lines: QuoteLineInput[];
};

export function isQuoteValidDays(value: number): value is QuoteValidDays {
  return value === 7 || value === 14 || value === 30;
}

export function addDaysIso(from: Date, days: number): string {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}
