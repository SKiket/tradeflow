import type { SupabaseClient } from "@supabase/supabase-js";

import { isBookingsEnabled } from "@/lib/bookings/feature-flag";
import { loadPublicBookingShop, type PublicBookingShop } from "@/lib/bookings/public-shop";
import { quoteAmountDueNowPence, type QuoteDepositType } from "@/lib/quotes/amount-due";
import { expireQuoteIfNeeded } from "@/lib/quotes/expire";
import { quoteRefParam } from "@/lib/quotes/quote-ref";
import { hasQuoteAccess, quoteAccessPath } from "@/lib/quotes/quote-token";
import { canAcceptOrders } from "@/lib/stripe/billing-gate";
import { canTakeCardPayments } from "@/lib/stripe/connect-capabilities";
import { createAdminClient } from "@/lib/supabase/admin";

export type PublicQuoteLine = {
  description: string;
  quantity: number;
  unitPricePence: number;
  lineTotalPence: number;
};

export type PublicQuoteView = {
  shopName: string;
  slug: string;
  title: string;
  notes: string | null;
  lines: PublicQuoteLine[];
  totalPence: number;
  dueNowPence: number;
  balancePence: number;
  durationMinutes: number;
  validUntil: string | null;
  status: string;
  buyerLang: "en" | "fr";
  buyerName: string;
  buyerPhone: string;
  freeCancelHours: number;
  policyNote: string | null;
  timezone: string;
  available: boolean;
  replaced: boolean;
  replacementPath: string | null;
  readyToBook: boolean;
};

type QuoteRow = {
  id: string;
  business_id: string;
  quote_ref: string;
  status: string;
  title: string;
  notes: string | null;
  duration_minutes: number;
  deposit_type: string;
  deposit_value: number;
  total_pence: number;
  valid_until: string | null;
  buyer_name: string | null;
  buyer_phone_e164: string | null;
  buyer_lang: string | null;
  service_id: string | null;
  booking_id: string | null;
  customer_id: string | null;
};

const QUOTE_SELECT =
  "id, business_id, quote_ref, status, title, notes, duration_minutes, deposit_type, deposit_value, total_pence, valid_until, buyer_name, buyer_phone_e164, buyer_lang, service_id, booking_id, customer_id";

export async function loadQuoteShop(
  slug: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<PublicBookingShop | null> {
  const shop = await loadPublicBookingShop(slug, supabase);
  if (!shop) return null;
  const { data: business } = await supabase
    .from("businesses")
    .select(
      "feature_flags, closed_at, dispute_balance_hold, stripe_subscription_status, stripe_connected_account_id, stripe_charges_enabled, stripe_transfers_capability_active",
    )
    .eq("id", shop.businessId)
    .maybeSingle();
  if (!business) return shop;
  const flagged = isBookingsEnabled(business.feature_flags);
  const canPay = canTakeCardPayments({
    stripe_connected_account_id:
      (business.stripe_connected_account_id as string | null) ?? null,
    stripe_charges_enabled: Boolean(business.stripe_charges_enabled),
    stripe_transfers_capability_active: Boolean(
      business.stripe_transfers_capability_active,
    ),
  });
  const canAccept = canAcceptOrders({
    stripe_subscription_status:
      (business.stripe_subscription_status as string | null) ?? null,
    closed_at: (business.closed_at as string | null) ?? null,
    dispute_balance_hold: Boolean(business.dispute_balance_hold),
  });
  const offered = flagged && !business.closed_at;
  return {
    ...shop,
    offered,
    available: offered && canPay && canAccept,
  };
}

export async function loadQuoteByRef(
  supabase: SupabaseClient,
  businessId: string,
  quoteRef: string,
): Promise<QuoteRow | null> {
  const ref = quoteRefParam(quoteRef);
  if (!ref) return null;
  const { data } = await supabase
    .from("quotes")
    .select(QUOTE_SELECT)
    .eq("business_id", businessId)
    .eq("quote_ref", ref)
    .maybeSingle();
  return (data as QuoteRow | null) ?? null;
}

export async function requireQuoteAccess(input: {
  slug: string;
  quoteRef: string;
  token: string;
}): Promise<
  | { ok: true; shop: PublicBookingShop; quote: QuoteRow }
  | { ok: false; status: number; error: string }
> {
  const allowed = await hasQuoteAccess(input);
  if (!allowed) return { ok: false, status: 404, error: "Quote not found." };
  const shop = await loadQuoteShop(input.slug);
  if (!shop) return { ok: false, status: 404, error: "Shop not found." };
  const admin = createAdminClient();
  const quote = await loadQuoteByRef(admin, shop.businessId, input.quoteRef);
  if (!quote) return { ok: false, status: 404, error: "Quote not found." };
  const status = await expireQuoteIfNeeded(admin, quote);
  return { ok: true, shop, quote: { ...quote, status } };
}

export async function loadPublicQuoteView(input: {
  slug: string;
  quoteRef: string;
  token: string;
}): Promise<PublicQuoteView | null> {
  const access = await requireQuoteAccess(input);
  if (!access.ok) return null;
  const admin = createAdminClient();
  const { data: lines } = await admin
    .from("quote_lines")
    .select("description, quantity, unit_price_pence, line_total_pence, position")
    .eq("quote_id", access.quote.id)
    .order("position", { ascending: true });

  const totalPence = Number(access.quote.total_pence);
  const dueNowPence = quoteAmountDueNowPence({
    totalPence,
    depositType: access.quote.deposit_type as QuoteDepositType,
    depositValue: Number(access.quote.deposit_value),
  });

  let replacementPath: string | null = null;
  if (access.quote.status === "void") {
    const { data: next } = await admin
      .from("quotes")
      .select("quote_ref, status")
      .eq("replaces_quote_id", access.quote.id)
      .eq("status", "sent")
      .maybeSingle();
    if (next?.quote_ref) {
      replacementPath = quoteAccessPath(access.shop.slug, next.quote_ref as string);
    }
  }

  return {
    shopName: access.shop.name,
    slug: access.shop.slug,
    title: access.quote.title,
    notes: access.quote.notes,
    lines: (lines ?? []).map((row) => ({
      description: row.description as string,
      quantity: Number(row.quantity),
      unitPricePence: Number(row.unit_price_pence),
      lineTotalPence: Number(row.line_total_pence),
    })),
    totalPence,
    dueNowPence,
    balancePence: Math.max(0, totalPence - dueNowPence),
    durationMinutes: Number(access.quote.duration_minutes),
    validUntil: access.quote.valid_until,
    status: access.quote.status,
    buyerLang: access.quote.buyer_lang === "fr" ? "fr" : "en",
    buyerName: access.quote.buyer_name ?? "",
    buyerPhone: access.quote.buyer_phone_e164 ?? "",
    freeCancelHours: access.shop.freeCancelHours,
    policyNote: access.shop.policyNote,
    timezone: access.shop.timezone,
    available: access.shop.available,
    replaced: access.quote.status === "void",
    replacementPath,
    readyToBook: access.quote.status === "sent" && Boolean(access.quote.service_id),
  };
}

export type { QuoteRow };
