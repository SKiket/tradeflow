import type { SupabaseClient } from "@supabase/supabase-js";

/** Keep last_activity_at at the latest known order, booking, quote, or inbound. */
export async function touchCustomerLastActivity(
  supabase: SupabaseClient,
  customerId: string,
  at: string = new Date().toISOString(),
): Promise<void> {
  if (!customerId) return;
  const { data } = await supabase
    .from("customers")
    .select("last_activity_at")
    .eq("id", customerId)
    .maybeSingle();
  const previous = (data?.last_activity_at as string | null) ?? null;
  if (previous && previous > at) return;
  const { error } = await supabase
    .from("customers")
    .update({ last_activity_at: at })
    .eq("id", customerId);
  if (error) {
    console.error("[customers] last_activity_at update failed", {
      customerId,
      error: error.message,
    });
  }
}
