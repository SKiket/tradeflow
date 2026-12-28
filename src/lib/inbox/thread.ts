import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAllRows } from "@/lib/supabase/fetch-all";

const IN_CHUNK = 200;

export function fetchThreadMessages(
  supabase: SupabaseClient,
  businessId: string,
  threadId: string,
) {
  return fetchAllRows((from, to) =>
    supabase
      .from("messages")
      .select(
        "id, direction, normalised_text, source_kind, ai_parse_result, created_at, customer_id, delivery_status, delivery_error_text, customers(phone_e164, name, preferred_language, last_customer_message_at, ai_paused_until)",
      )
      .eq("thread_id", threadId)
      .eq("business_id", businessId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

export async function fetchThreadReplays(
  supabase: SupabaseClient,
  inboundIds: string[],
) {
  const replays: Record<string, unknown>[] = [];
  for (let i = 0; i < inboundIds.length; i += IN_CHUNK) {
    const slice = inboundIds.slice(i, i + IN_CHUNK);
    const { rows, error } = await fetchAllRows((from, to) =>
      supabase
        .from("pending_replays")
        .select("inbound_message_id, status, cancel_reason, last_error")
        .in("inbound_message_id", slice)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    );
    if (error) return [];
    replays.push(...rows);
  }
  return replays;
}
