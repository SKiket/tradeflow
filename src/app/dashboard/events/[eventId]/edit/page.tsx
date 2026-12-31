import { notFound } from "next/navigation";

import { shopHm, shopYmd } from "@/lib/bookings/seller-time";
import { requireEventsSeller } from "@/lib/events/require-events";
import { EVENT_TIMEZONE } from "@/lib/events/types";
import { penceToPoundsInput } from "@/lib/orders/display";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { EventForm } from "../../event-form";

export default async function EditEventPage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  const seller = await requireEventsSeller();
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";

  const { data: event } = await seller.supabase
    .from("events")
    .select("id, title, venue, description, starts_at, ends_at, status")
    .eq("id", eventId)
    .eq("business_id", seller.businessId)
    .maybeSingle();
  if (!event) notFound();

  const { data: types } = await seller.supabase
    .from("ticket_types")
    .select("id, name, price_pence, quantity, max_per_order, sort_order")
    .eq("event_id", eventId)
    .is("archived_at", null)
    .order("sort_order", { ascending: true });

  const starts = new Date(event.starts_at as string);
  const ends = event.ends_at ? new Date(event.ends_at as string) : null;

  return (
    <EventForm
      lang={lang === "fr" ? "fr" : "en"}
      eventId={eventId}
      initial={{
        title: event.title as string,
        venue: (event.venue as string | null) ?? "",
        description: (event.description as string | null) ?? "",
        startDate: shopYmd(starts, EVENT_TIMEZONE),
        startTime: shopHm(starts, EVENT_TIMEZONE),
        endTime: ends ? shopHm(ends, EVENT_TIMEZONE) : "",
        ticketTypes: (types ?? []).map((row) => ({
          id: row.id as string,
          name: row.name as string,
          pricePounds: penceToPoundsInput(Number(row.price_pence)),
          quantity: String(row.quantity),
          maxPerOrder: String(row.max_per_order),
        })),
      }}
    />
  );
}
