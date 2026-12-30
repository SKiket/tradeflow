import type { SupabaseClient } from "@supabase/supabase-js";

export const DEFAULT_PROVIDER_NAME = "Main";

/**
 * Create the shop's default diary provider if it does not already have one.
 * Existing shops are backfilled by 20261230210000_bookings_foundation.sql.
 * New shops are created in onboarding and then call this helper.
 */
export async function ensureDefaultProvider(
  supabase: SupabaseClient,
  businessId: string,
): Promise<{ id: string } | { error: string }> {
  const { data: existing, error: readError } = await supabase
    .from("providers")
    .select("id")
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .order("sort_order", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (readError) return { error: readError.message };
  if (existing?.id) return { id: existing.id as string };

  const { data: created, error: insertError } = await supabase
    .from("providers")
    .insert({
      business_id: businessId,
      name: DEFAULT_PROVIDER_NAME,
      active: true,
      sort_order: 0,
    })
    .select("id")
    .single();
  if (insertError || !created) {
    return { error: insertError?.message ?? "Could not create the default provider." };
  }
  return { id: created.id as string };
}
