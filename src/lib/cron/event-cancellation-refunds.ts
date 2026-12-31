import type { SupabaseClient } from "@supabase/supabase-js";

import { runEventCancellationRefunds } from "@/lib/events/cancel-event";

export async function runEventCancellationRefundsJob(
  supabase: SupabaseClient,
): Promise<Record<string, unknown>> {
  return runEventCancellationRefunds(supabase);
}
