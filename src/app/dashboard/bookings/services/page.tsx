import { bookingsCopy } from "@/lib/bookings/copy";
import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { ServicesClient, type ServiceListItem } from "./services-client";

export default async function BookingServicesPage() {
  const { supabase, businessId } = await requireBookingsSeller();
  const lang = (await getBusinessSellerLanguage(supabase, businessId)) ?? "en";
  const copy = bookingsCopy(lang);
  const { data, error } = await supabase
    .from("services")
    .select(
      "id, name, description, duration_minutes, buffer_minutes, price_pence, payment_mode, deposit_type, deposit_value, active, deleted_at, sort_order",
    )
    .eq("business_id", businessId)
    .is("quote_id", null)
    .order("active", { ascending: false })
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });

  if (error) {
    return <p className="text-sm text-destructive">{copy.loadError} {error.message}</p>;
  }

  return (
    <ServicesClient
      lang={lang === "fr" ? "fr" : "en"}
      businessId={businessId}
      services={(data ?? []) as ServiceListItem[]}
    />
  );
}
