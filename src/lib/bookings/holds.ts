import type { SupabaseClient } from "@supabase/supabase-js";

/** Expire stale pending_payment holds so the exclusion constraint frees the slot. */
export async function expireStaleHolds(
  supabase: SupabaseClient,
  providerId: string,
  now: Date = new Date(),
): Promise<void> {
  await supabase
    .from("bookings")
    .update({ status: "expired" })
    .eq("provider_id", providerId)
    .eq("status", "pending_payment")
    .lte("hold_expires_at", now.toISOString());
}
