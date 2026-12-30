import { bookingsCopy } from "@/lib/bookings/copy";
import { ensureDefaultProvider } from "@/lib/bookings/default-provider";
import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { HoursClient, type HoursRow, type TimeOffItem } from "./hours-client";

export default async function BookingHoursPage() {
  const { supabase, businessId, timezone } = await requireBookingsSeller();
  const lang = (await getBusinessSellerLanguage(supabase, businessId)) ?? "en";
  const copy = bookingsCopy(lang);
  const provider = await ensureDefaultProvider(supabase, businessId);
  if ("error" in provider) {
    return <p className="text-sm text-destructive">{provider.error}</p>;
  }

  const [{ data: hours, error: hoursError }, { data: timeOff, error: timeOffError }, { data: bookings }] =
    await Promise.all([
      supabase
        .from("opening_hours")
        .select("id, weekday, opens, closes")
        .eq("business_id", businessId)
        .eq("provider_id", provider.id)
        .order("weekday")
        .order("opens"),
      supabase
        .from("time_off")
        .select("id, starts_at, ends_at, reason, provider_id")
        .eq("business_id", businessId)
        .is("provider_id", null)
        .gte("ends_at", new Date().toISOString())
        .order("starts_at"),
      supabase
        .from("bookings")
        .select("starts_at, ends_at, status, buyer_name, booking_ref")
        .eq("business_id", businessId)
        .in("status", ["pending_payment", "confirmed"]),
    ]);

  if (hoursError || timeOffError) {
    return (
      <p className="text-sm text-destructive">
        {copy.loadError} {hoursError?.message ?? timeOffError?.message}
      </p>
    );
  }

  return (
    <HoursClient
      lang={lang === "fr" ? "fr" : "en"}
      businessId={businessId}
      providerId={provider.id}
      timezone={timezone}
      hours={(hours ?? []) as HoursRow[]}
      timeOff={(timeOff ?? []) as TimeOffItem[]}
      bookings={
        (bookings ?? []) as {
          starts_at: string;
          ends_at: string;
          status: string;
          buyer_name: string | null;
          booking_ref: string;
        }[]
      }
    />
  );
}
