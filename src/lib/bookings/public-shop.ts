import type { SupabaseClient } from "@supabase/supabase-js";

import { isBookingsEnabled } from "@/lib/bookings/feature-flag";
import { amountDueNowPence } from "@/lib/bookings/payment-due";
import type { DepositType, PaymentMode } from "@/lib/bookings/types";
import { canAcceptOrders } from "@/lib/stripe/billing-gate";
import { canTakeCardPayments } from "@/lib/stripe/connect-capabilities";
import { createAdminClient } from "@/lib/supabase/admin";

const SLUG_RE = /^[a-z0-9-]+$/;

export type PublicBookingService = {
  id: string;
  name: string;
  durationMinutes: number;
  pricePence: number;
  /** Amount due now with no customer override. */
  payNowPence: number;
};

export type PublicBookingShop = {
  businessId: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  accentColor: string | null;
  timezone: string;
  maxAdvanceDays: number;
  offered: boolean;
  available: boolean;
  connectedAccountId: string | null;
  subscriptionStatus: string | null;
  services: PublicBookingService[];
  freeCancelHours: number;
  policyNote: string | null;
};

/**
 * Public booking shop for a storefront slug.
 * Uses the service-role client. Never returns cost, Stripe secrets, or other customers.
 */
export async function loadPublicBookingShop(
  slug: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<PublicBookingShop | null> {
  return loadPublicBookingShopInternal(slug, supabase, false);
}

/** Quote booking can run even when the shop has no public services. */
export async function loadQuoteBookingShop(
  slug: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<PublicBookingShop | null> {
  return loadPublicBookingShopInternal(slug, supabase, true);
}

async function loadPublicBookingShopInternal(
  slug: string,
  supabase: SupabaseClient,
  quoteFlow: boolean,
): Promise<PublicBookingShop | null> {
  const trimmed = slug.trim();
  if (!SLUG_RE.test(trimmed)) return null;

  const { data: business, error } = await supabase
    .from("businesses")
    .select(
      "id, name, logo_url, storefront_accent_color, timezone, booking_max_advance_days, booking_free_cancel_hours, booking_policy_note, feature_flags, stripe_subscription_status, closed_at, dispute_balance_hold, stripe_connected_account_id, stripe_charges_enabled, stripe_transfers_capability_active",
    )
    .eq("slug", trimmed)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !business) return null;

  const { data: services } = await supabase
    .from("services")
    .select(
      "id, name, duration_minutes, price_pence, payment_mode, deposit_type, deposit_value",
    )
    .eq("business_id", business.id)
    .eq("active", true)
    .is("deleted_at", null)
    .is("quote_id", null)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });

  const publicServices: PublicBookingService[] = (services ?? []).map((row) => {
    const pricePence = Number(row.price_pence);
    return {
      id: row.id as string,
      name: row.name as string,
      durationMinutes: Number(row.duration_minutes),
      pricePence,
      payNowPence: amountDueNowPence({
        pricePence,
        paymentMode: row.payment_mode as PaymentMode,
        depositType: row.deposit_type as DepositType,
        depositValue: Number(row.deposit_value),
      }),
    };
  });

  const flagged = isBookingsEnabled(business.feature_flags);
  const offered = quoteFlow
    ? flagged && !business.closed_at
    : flagged && publicServices.length > 0 && !business.closed_at;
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

  return {
    businessId: business.id as string,
    slug: trimmed,
    name: business.name as string,
    logoUrl: (business.logo_url as string | null) ?? null,
    accentColor: (business.storefront_accent_color as string | null) ?? null,
    timezone: (business.timezone as string) || "Europe/London",
    maxAdvanceDays: Number(business.booking_max_advance_days ?? 60),
    offered,
    available: offered && canPay && canAccept,
    connectedAccountId:
      (business.stripe_connected_account_id as string | null) ?? null,
    subscriptionStatus:
      (business.stripe_subscription_status as string | null) ?? null,
    services: publicServices,
    freeCancelHours: Number(business.booking_free_cancel_hours ?? 24),
    policyNote:
      typeof business.booking_policy_note === "string" &&
      business.booking_policy_note.trim()
        ? business.booking_policy_note.trim()
        : null,
  };
}
