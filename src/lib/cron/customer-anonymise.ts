import type { SupabaseClient } from "@supabase/supabase-js";

export async function runCustomerAnonymise(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<{ anonymised: number; cutoff: string }> {
  const cutoffDate = new Date(now.getTime());
  cutoffDate.setUTCFullYear(cutoffDate.getUTCFullYear() - 2);
  const cutoff = cutoffDate.toISOString();
  const { data, error } = await supabase.rpc("anonymise_inactive_customers", {
    p_cutoff: cutoff,
  });
  if (error) {
    throw new Error(error.message);
  }
  const anonymised = typeof data === "number" ? data : Number(data ?? 0);
  return { anonymised, cutoff };
}
