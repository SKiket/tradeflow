import { resolveLang, type SupportedLang } from "@/lib/i18n";

export const PAY_PAGE_MESSAGE_IDS = [
  "pay.order_confirmed",
  "pay.payment_cancelled",
  "pay.payment_submitted",
  "pay.thank_you_whatsapp",
  "pay.processing_payment",
  "pay.payment_received_details",
  "pay.bank_processing",
  "pay.status_fallback",
  "pay.includes_delivery",
  "pay.includes_free_delivery",
  "pay.track_order",
  "pay.cancelled_closed",
  "pay.cancelled_retry",
] as const;

/**
 * Pay-result language: customer preferred_language, then Accept-Language
 * (fr* => fr), then English.
 */
export function resolvePayPageLang(input: {
  customerPreferredLanguage?: string | null;
  acceptLanguage?: string | null;
}): SupportedLang {
  const customer = input.customerPreferredLanguage?.trim();
  if (customer) return resolveLang(customer);

  const first = (input.acceptLanguage ?? "").split(",")[0]?.trim() ?? "";
  if (first.toLowerCase().startsWith("fr")) return "fr";
  return resolveLang(first || null);
}

export function preferredLanguageFromJoin(
  customers:
    | { preferred_language?: string | null }
    | { preferred_language?: string | null }[]
    | null
    | undefined,
): string | null {
  const customer = Array.isArray(customers) ? customers[0] : customers;
  const lang = customer?.preferred_language;
  return typeof lang === "string" && lang.trim() ? lang : null;
}
