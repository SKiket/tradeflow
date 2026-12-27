import type { SupabaseClient } from "@supabase/supabase-js";

import { ORDER_STATUS } from "@/lib/orders/status";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

function londonYmd(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Dispatched order ids for today (London), past the PostgREST 1000-row cap. */
export async function loadTodayDispatchedOrderIds(
  supabase: SupabaseClient,
  today = londonYmd(new Date()),
): Promise<string[]> {
  const { rows: history } = await fetchAllRows<{
    order_id: string;
    changed_at: string;
  }>((from, to) =>
    supabase
      .from("order_status_history")
      .select("order_id, changed_at")
      .eq("to_status", ORDER_STATUS.DISPATCHED)
      .order("changed_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  return [
    ...new Set(
      history
        .filter((row) => {
          const at = typeof row.changed_at === "string" ? row.changed_at : "";
          return at && londonYmd(new Date(at)) === today;
        })
        .map((row) => String(row.order_id)),
    ),
  ];
}
