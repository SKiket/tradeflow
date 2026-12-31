import type { SupabaseClient } from "@supabase/supabase-js";

import { availableTicketsAdmin, eventsAdmin } from "@/lib/events/buyer-reads";
import { isEventsEnabled } from "@/lib/events/feature-flag";
import { canAcceptOrders } from "@/lib/stripe/billing-gate";
import { canTakeCardPayments } from "@/lib/stripe/connect-capabilities";
import { createAdminClient } from "@/lib/supabase/admin";

const SLUG_RE = /^[a-z0-9-]+$/;

export type PublicTicketShop = {
  businessId: string;
  slug: string;
  name: string;
  enabled: boolean;
  available: boolean;
  connectedAccountId: string | null;
  subscriptionStatus: string | null;
  refundCutoffHours: number;
};

export type PublicEventListItem = {
  id: string;
  title: string;
  startsAt: string;
  venue: string | null;
};

export type PublicTicketType = {
  id: string;
  name: string;
  pricePence: number;
  maxPerOrder: number;
  remaining: number;
};

export type PublicEventDetail = PublicEventListItem & {
  description: string | null;
  types: PublicTicketType[];
};

export async function loadPublicTicketShop(
  slug: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<PublicTicketShop | null> {
  const trimmed = slug.trim();
  if (!SLUG_RE.test(trimmed)) return null;
  const { data } = await supabase
    .from("businesses")
    .select(
      "id, name, slug, feature_flags, event_refund_cutoff_hours, stripe_subscription_status, closed_at, dispute_balance_hold, stripe_connected_account_id, stripe_charges_enabled, stripe_transfers_capability_active",
    )
    .eq("slug", trimmed)
    .is("deleted_at", null)
    .maybeSingle();
  if (!data) return null;
  const enabled = isEventsEnabled(data.feature_flags);
  const takingOrders = canAcceptOrders({
    stripe_subscription_status:
      (data.stripe_subscription_status as string | null) ?? null,
    closed_at: (data.closed_at as string | null) ?? null,
    dispute_balance_hold: (data.dispute_balance_hold as boolean | null) ?? false,
  });
  const cards = canTakeCardPayments({
    stripe_connected_account_id:
      (data.stripe_connected_account_id as string | null) ?? null,
    stripe_charges_enabled: Boolean(data.stripe_charges_enabled),
    stripe_transfers_capability_active: Boolean(
      data.stripe_transfers_capability_active,
    ),
  });
  return {
    businessId: data.id as string,
    slug: data.slug as string,
    name: data.name as string,
    enabled,
    available: enabled && takingOrders,
    connectedAccountId: cards
      ? ((data.stripe_connected_account_id as string | null) ?? null)
      : null,
    subscriptionStatus: (data.stripe_subscription_status as string | null) ?? null,
    refundCutoffHours: Number(data.event_refund_cutoff_hours ?? 48),
  };
}

export async function shopHasPublicEvents(
  businessId: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<boolean> {
  const { count } = await supabase
    .from("events")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId)
    .eq("status", "published")
    .gt("starts_at", new Date().toISOString());
  return (count ?? 0) > 0;
}

export async function listPublicEvents(
  businessId: string,
  supabase: SupabaseClient = eventsAdmin(),
): Promise<PublicEventListItem[]> {
  const { data } = await supabase
    .from("events")
    .select("id, title, starts_at, venue")
    .eq("business_id", businessId)
    .eq("status", "published")
    .gt("starts_at", new Date().toISOString())
    .order("starts_at", { ascending: true });
  return (data ?? []).map((row) => ({
    id: row.id as string,
    title: row.title as string,
    startsAt: row.starts_at as string,
    venue: (row.venue as string | null) ?? null,
  }));
}

export async function loadPublicEvent(
  businessId: string,
  eventId: string,
  supabase: SupabaseClient = eventsAdmin(),
): Promise<PublicEventDetail | null> {
  const { data: event } = await supabase
    .from("events")
    .select("id, title, description, venue, starts_at, status")
    .eq("id", eventId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (
    !event ||
    event.status !== "published" ||
    Date.parse(event.starts_at as string) <= Date.now()
  ) {
    return null;
  }
  const { data: types } = await supabase
    .from("ticket_types")
    .select("id, name, price_pence, max_per_order, sort_order")
    .eq("event_id", eventId)
    .is("archived_at", null)
    .order("sort_order", { ascending: true });
  const remaining = await availableTicketsAdmin(supabase, eventId);
  const left = new Map(
    remaining.map((row) => [row.ticket_type_id, Number(row.remaining)]),
  );
  return {
    id: event.id as string,
    title: event.title as string,
    startsAt: event.starts_at as string,
    venue: (event.venue as string | null) ?? null,
    description: (event.description as string | null) ?? null,
    types: (types ?? []).map((row) => ({
      id: row.id as string,
      name: row.name as string,
      pricePence: Number(row.price_pence),
      maxPerOrder: Number(row.max_per_order),
      remaining: Math.max(0, left.get(row.id as string) ?? 0),
    })),
  };
}
