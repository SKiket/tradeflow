import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Lazy expiry: sent quotes whose valid_until has passed become expired.
 * Conditional so a concurrent accept cannot race a stale read.
 */
export async function expireQuoteIfNeeded(
  supabase: SupabaseClient,
  quote: {
    id: string;
    status: string;
    valid_until: string | null;
  },
  now: Date = new Date(),
): Promise<string> {
  if (quote.status !== "sent" || !quote.valid_until) return quote.status;
  if (Date.parse(quote.valid_until) > now.getTime()) return quote.status;
  const { data } = await supabase
    .from("quotes")
    .update({ status: "expired" })
    .eq("id", quote.id)
    .eq("status", "sent")
    .lte("valid_until", now.toISOString())
    .select("status")
    .maybeSingle();
  return (data?.status as string | undefined) ?? "expired";
}

export async function expireSentQuotesForBusiness(
  supabase: SupabaseClient,
  businessId: string,
  now: Date = new Date(),
): Promise<void> {
  await supabase
    .from("quotes")
    .update({ status: "expired" })
    .eq("business_id", businessId)
    .eq("status", "sent")
    .lte("valid_until", now.toISOString());
}
