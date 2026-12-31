import Link from "next/link";
import { notFound } from "next/navigation";

import { eventHasSales } from "@/lib/events/capacity";
import { cancelPreview, eventRefundFailures } from "@/lib/events/cancel-event";
import { eventsCopy, eventStatusLabel } from "@/lib/events/copy";
import { formatEventDateTime, maskPhone } from "@/lib/events/format";
import { requireEventsSeller } from "@/lib/events/require-events";
import { doorUrl } from "@/lib/events/tokens";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { AttendeesClient, type AttendeeRow } from "../attendees-client";
import { DoorLinkPanel } from "../door-link-panel";
import { EventActions } from "../event-actions";

export default async function EventDetailPage({
  params,
}: {
  params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  const seller = await requireEventsSeller();
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const copy = eventsCopy(lang);

  const { data: event } = await seller.supabase
    .from("events")
    .select("id, title, venue, starts_at, status, door_link_version")
    .eq("id", eventId)
    .eq("business_id", seller.businessId)
    .maybeSingle();
  if (!event) notFound();

  const [{ data: types }, { data: tickets }, hasSales] = await Promise.all([
    seller.supabase
      .from("ticket_types")
      .select("id, name")
      .eq("event_id", eventId),
    seller.supabase
      .from("tickets")
      .select("id, ref, holder_name, holder_phone_e164, ticket_type_id, status")
      .eq("event_id", eventId)
      .order("created_at", { ascending: true }),
    eventHasSales(seller.supabase, eventId),
  ]);
  const [preview, failedRefunds] = await Promise.all([
    cancelPreview(seller.supabase, eventId),
    eventRefundFailures(seller.supabase, eventId),
  ]);
  const typeName = new Map((types ?? []).map((row) => [row.id as string, row.name as string]));
  const attendees: AttendeeRow[] = (tickets ?? []).map((row) => ({
    id: row.id as string,
    ref: row.ref as string,
    holder_name: (row.holder_name as string) || "—",
    phone_masked: maskPhone(row.holder_phone_e164 as string | null),
    type_name: typeName.get(row.ticket_type_id as string) ?? "",
    status: row.status as string,
  }));

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm text-muted-foreground">
          {eventStatusLabel(event.status as string, lang)}
        </p>
        <h2 className="text-lg font-medium">{event.title as string}</h2>
        <p className="text-sm text-muted-foreground">
          {formatEventDateTime(event.starts_at as string, lang)}
          {event.venue ? ` · ${event.venue as string}` : ""}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link
          href={`/dashboard/events/${eventId}/edit`}
          className="inline-flex min-h-11 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium text-[var(--copalla-navy)]"
        >
          {copy.edit}
        </Link>
        <Link
          href={`/dashboard/events/${eventId}/check-in`}
          className="inline-flex min-h-11 items-center rounded-full bg-[var(--copalla-amber)] px-4 text-sm font-medium text-[var(--copalla-navy)]"
        >
          {copy.checkIn}
        </Link>
      </div>
      <DoorLinkPanel
        lang={lang === "fr" ? "fr" : "en"}
        eventId={eventId}
        initialVersion={Number(event.door_link_version ?? 0)}
        initialUrl={
          Number(event.door_link_version ?? 0) >= 1
            ? doorUrl(eventId, Number(event.door_link_version))
            : null
        }
      />
      <EventActions
        lang={lang === "fr" ? "fr" : "en"}
        eventId={eventId}
        status={event.status as string}
        hasSales={hasSales}
        ticketCount={preview.ticketCount}
        refundPence={preview.refundPence}
        failedRefunds={failedRefunds}
      />
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{copy.attendees}</h3>
        <AttendeesClient
          lang={lang === "fr" ? "fr" : "en"}
          eventId={eventId}
          attendees={attendees}
        />
      </section>
    </div>
  );
}
