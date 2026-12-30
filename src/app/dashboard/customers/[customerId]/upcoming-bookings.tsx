import type { SupabaseClient } from "@supabase/supabase-js";

import { bookingsCopy } from "@/lib/bookings/copy";
import { formatShopDateTime } from "@/lib/bookings/seller-time";
import { formatPence } from "@/lib/orders/display";

export async function CustomerUpcomingBookings({
  supabase,
  businessId,
  customerId,
  timezone,
  lang,
}: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  timezone: string;
  lang: "en" | "fr";
}) {
  const copy = bookingsCopy(lang);
  const { data, error } = await supabase
    .from("bookings")
    .select("id, starts_at, status, booking_ref, price_pence_snapshot, services(name)")
    .eq("business_id", businessId)
    .eq("customer_id", customerId)
    .gte("starts_at", new Date().toISOString())
    .in("status", ["pending_payment", "confirmed"])
    .order("starts_at")
    .limit(20);

  if (error) {
    return (
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {copy.upcomingBookings}
        </h2>
        <p className="text-sm text-destructive">{copy.loadError}</p>
      </section>
    );
  }

  const rows = data ?? [];
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {copy.upcomingBookings}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.emptyUpcoming}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => {
            const service = row.services as { name?: string } | { name?: string }[] | null;
            const serviceName = Array.isArray(service) ? service[0]?.name : service?.name;
            return (
              <li key={row.id as string} className="rounded-xl border p-3 text-sm">
                <p className="font-medium">{serviceName ?? "Booking"}</p>
                <p className="text-muted-foreground">
                  {formatShopDateTime(row.starts_at as string, timezone, lang)} · {row.booking_ref as string} ·{" "}
                  {formatPence(Number(row.price_pence_snapshot ?? 0))}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
