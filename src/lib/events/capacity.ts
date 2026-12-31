import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAllRows } from "@/lib/supabase/fetch-all";

const OCCUPIED = new Set(["valid", "checked_in"]);

export async function occupiedForTicketType(
  supabase: SupabaseClient,
  ticketTypeId: string,
  now = new Date(),
): Promise<number> {
  const { rows, error } = await fetchAllRows<{
    status: string;
    ticket_order_id: string;
  }>((from, to) =>
    supabase
      .from("tickets")
      .select("status, ticket_order_id")
      .eq("ticket_type_id", ticketTypeId)
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) throw new Error(error);

  const heldOrderIds = [
    ...new Set(
      rows.filter((row) => row.status === "held").map((row) => row.ticket_order_id),
    ),
  ];
  const liveHolds = new Set<string>();
  if (heldOrderIds.length > 0) {
    const { data } = await supabase
      .from("ticket_orders")
      .select("id, hold_expires_at")
      .in("id", heldOrderIds);
    for (const order of data ?? []) {
      if (
        order.hold_expires_at &&
        Date.parse(order.hold_expires_at as string) > now.getTime()
      ) {
        liveHolds.add(order.id as string);
      }
    }
  }

  return rows.filter(
    (row) =>
      OCCUPIED.has(row.status) ||
      (row.status === "held" && liveHolds.has(row.ticket_order_id)),
  ).length;
}

export async function soldCountForEvent(
  supabase: SupabaseClient,
  eventId: string,
): Promise<number> {
  const { count } = await supabase
    .from("tickets")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .in("status", ["valid", "checked_in"]);
  return count ?? 0;
}

export async function eventHasSales(
  supabase: SupabaseClient,
  eventId: string,
  now = new Date(),
): Promise<boolean> {
  const sold = await soldCountForEvent(supabase, eventId);
  if (sold > 0) return true;
  const { data: held } = await supabase
    .from("tickets")
    .select("ticket_order_id")
    .eq("event_id", eventId)
    .eq("status", "held");
  const orderIds = [...new Set((held ?? []).map((row) => row.ticket_order_id as string))];
  if (orderIds.length === 0) return false;
  const { data: orders } = await supabase
    .from("ticket_orders")
    .select("id, hold_expires_at")
    .in("id", orderIds);
  return (orders ?? []).some(
    (order) =>
      order.hold_expires_at &&
      Date.parse(order.hold_expires_at as string) > now.getTime(),
  );
}
