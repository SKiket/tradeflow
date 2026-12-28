import type { SupabaseClient } from "@supabase/supabase-js";

import { isMissingColumnError } from "@/lib/orders/delivery-options";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

type OrderRow = Record<string, unknown>;

export function readyForCollectionAtOf(row: OrderRow): string | null {
  const value = row.ready_for_collection_at;
  return typeof value === "string" && value ? value : null;
}

/** Seller orders, newest first, with ready_for_collection_at when available. */
export async function fetchSellerOrdersList(
  supabase: SupabaseClient,
  businessId: string,
  customerId?: string,
) {
  const load = (select: string) =>
    fetchAllRows<OrderRow>((from, to) => {
      const query = supabase
        .from("orders")
        .select(select)
        .eq("business_id", businessId);
      return (customerId ? query.eq("customer_id", customerId) : query)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to)
        .returns<OrderRow[]>();
    });

  const base = customerId
    ? "id, order_ref, status, total_pence, refunded_amount_pence, created_at, delivery_method, packed_at"
    : "id, order_ref, status, total_pence, created_at, delivery_method, packed_at, customers(phone_e164, name)";

  let result = await load(
    `ready_for_collection_at, collect_proposed_text, collect_confirmed_at, ${base}`,
  );
  if (
    result.error &&
    (isMissingColumnError(result.error, "collect_proposed_text") ||
      isMissingColumnError(result.error, "collect_confirmed_at"))
  ) {
    result = await load(`ready_for_collection_at, ${base}`);
  }
  if (
    result.error &&
    isMissingColumnError(result.error, "ready_for_collection_at")
  ) {
    result = await load(base);
  }
  if (result.error && /packed_at/i.test(result.error)) {
    result = await load(base.replace(", packed_at", ""));
  }
  return result;
}
