import Link from "next/link";

import { soldCountForEvent } from "@/lib/events/capacity";
import { eventsCopy, eventStatusLabel } from "@/lib/events/copy";
import { formatEventDateTime } from "@/lib/events/format";
import { requireEventsSeller } from "@/lib/events/require-events";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

function chipClass(status: string): string {
  if (status === "published") {
    return "bg-[var(--tf-highlight-bg)] text-[var(--copalla-navy)]";
  }
  if (status === "cancelled") {
    return "bg-tradeflow-status-danger text-tradeflow-status-danger-text";
  }
  return "bg-muted text-muted-foreground";
}

export default async function EventsListPage() {
  const seller = await requireEventsSeller();
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const copy = eventsCopy(lang);
  const { data, error } = await seller.supabase
    .from("events")
    .select("id, title, venue, starts_at, status")
    .eq("business_id", seller.businessId)
    .order("starts_at", { ascending: true });

  if (error) {
    return <p className="text-sm text-destructive">{copy.loadError}</p>;
  }

  const now = Date.now();
  const events = data ?? [];
  const upcoming = events.filter((row) => Date.parse(row.starts_at as string) >= now);
  const past = events.filter((row) => Date.parse(row.starts_at as string) < now).reverse();

  async function card(row: (typeof events)[number]) {
    const sold = await soldCountForEvent(seller.supabase, row.id as string);
    const { data: types } = await seller.supabase
      .from("ticket_types")
      .select("quantity")
      .eq("event_id", row.id)
      .is("archived_at", null);
    const capacity = (types ?? []).reduce(
      (sum, type) => sum + Number(type.quantity ?? 0),
      0,
    );
    return (
      <li key={row.id as string}>
        <Link href={`/dashboard/events/${row.id}`} className="block rounded-xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">{row.title as string}</p>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${chipClass(row.status as string)}`}
            >
              {eventStatusLabel(row.status as string, lang)}
            </span>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatEventDateTime(row.starts_at as string, lang)}
            {row.venue ? ` · ${row.venue as string}` : ""}
          </p>
          <p className="mt-1 font-sans text-sm tabular-nums">
            {copy.soldCapacity(sold, capacity)}
          </p>
        </Link>
      </li>
    );
  }

  return (
    <div className="space-y-6">
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      ) : null}
      {upcoming.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-sm font-medium">{copy.upcoming}</h2>
          <ul className="space-y-3">{await Promise.all(upcoming.map(card))}</ul>
        </section>
      ) : null}
      {past.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-sm font-medium">{copy.past}</h2>
          <ul className="space-y-3">{await Promise.all(past.map(card))}</ul>
        </section>
      ) : null}
    </div>
  );
}
