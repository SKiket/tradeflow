import type { SupabaseClient } from "@supabase/supabase-js";

import { formatDateTime } from "@/lib/orders/display";

export const MARKETING_CONSENT_SOURCES = [
  "storefront_checkout",
  "booking",
  "whatsapp_reply",
  "seller_manual",
  "import",
  "legacy",
] as const;

export type MarketingConsentSource = (typeof MARKETING_CONSENT_SOURCES)[number];

export type MarketingConsentFields = {
  broadcast_opt_in: boolean | null;
  marketing_opted_in_at: string | null;
  marketing_consent_source: string | null;
  marketing_opted_out_at: string | null;
};

const SOURCE_LABEL: Record<string, string> = {
  storefront_checkout: "storefront checkout",
  booking: "booking",
  whatsapp_reply: "WhatsApp reply",
  seller_manual: "seller",
  import: "import",
  legacy: "legacy",
};

export function isMarketingConsentSource(
  value: string | null | undefined,
): value is MarketingConsentSource {
  return (
    typeof value === "string" &&
    (MARKETING_CONSENT_SOURCES as readonly string[]).includes(value)
  );
}

/** Profile copy for the current marketing consent state. */
export function marketingConsentLabel(row: MarketingConsentFields): string {
  const optedIn = row.broadcast_opt_in !== false;
  if (!optedIn) {
    if (row.marketing_opted_out_at) {
      return `Opted out on ${formatDateTime(row.marketing_opted_out_at)}`;
    }
    return "Opted out";
  }
  if (
    row.marketing_consent_source === "legacy" ||
    !row.marketing_opted_in_at
  ) {
    return "Opted in before we recorded consent (legacy)";
  }
  const source =
    SOURCE_LABEL[row.marketing_consent_source ?? ""] ??
    row.marketing_consent_source ??
    "unknown";
  return `Marketing: opted in on ${formatDateTime(row.marketing_opted_in_at)} via ${source}`;
}

export function marketingConsentAction(
  text: string,
): "in" | "out" | null {
  const normalised = text.trim().toLowerCase().replace(/[.!]+$/g, "");
  if (
    normalised === "stop" ||
    normalised === "stopall" ||
    normalised === "unsubscribe" ||
    normalised === "opt out" ||
    normalised === "optout"
  ) {
    return "out";
  }
  if (
    normalised === "start" ||
    normalised === "unstop" ||
    normalised === "subscribe" ||
    normalised === "opt in" ||
    normalised === "optin"
  ) {
    return "in";
  }
  return null;
}

export async function recordMarketingOptIn(
  supabase: SupabaseClient,
  customerId: string,
  source: MarketingConsentSource,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await supabase
    .from("customers")
    .update({
      broadcast_opt_in: true,
      marketing_opted_in_at: new Date().toISOString(),
      marketing_consent_source: source,
      marketing_opted_out_at: null,
    })
    .eq("id", customerId)
    .is("deleted_at", null)
    .is("anonymised_at", null);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function recordMarketingOptOut(
  supabase: SupabaseClient,
  customerId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await supabase
    .from("customers")
    .update({
      broadcast_opt_in: false,
      marketing_opted_out_at: new Date().toISOString(),
    })
    .eq("id", customerId)
    .is("deleted_at", null)
    .is("anonymised_at", null);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
