import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Buyer-facing reads. Seller dashboard code must not import this file;
 * it uses the authenticated client and RLS instead.
 */
export function eventsAdmin(): SupabaseClient {
  return createAdminClient();
}

export async function availableTicketsAdmin(
  admin: SupabaseClient,
  eventId: string,
): Promise<{ ticket_type_id: string; remaining: number }[]> {
  const { data, error } = await admin.rpc("available_tickets", {
    p_event_id: eventId,
  });
  if (error) throw new Error(error.message);
  return (data ?? []) as { ticket_type_id: string; remaining: number }[];
}

export async function reserveTicketsAdmin(
  admin: SupabaseClient,
  params: {
    eventId: string;
    items: { ticket_type_id: string; quantity: number }[];
    buyerName: string;
    buyerPhone: string;
    buyerLang?: "en" | "fr";
    buyerEmail?: string | null;
    holdMinutes?: number;
  },
) {
  return admin.rpc("reserve_tickets", {
    p_event_id: params.eventId,
    p_items: params.items,
    p_buyer_name: params.buyerName,
    p_buyer_phone_e164: params.buyerPhone,
    p_buyer_lang: params.buyerLang ?? "en",
    p_buyer_email: params.buyerEmail ?? null,
    p_hold_minutes: params.holdMinutes ?? 30,
  });
}
