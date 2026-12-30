import { requireBookingsSeller } from "@/lib/bookings/require-bookings";

import { BookingsTabs } from "./bookings-tabs";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { bookingsCopy } from "@/lib/bookings/copy";

export default async function BookingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { supabase, businessId } = await requireBookingsSeller();
  const lang = ((await getBusinessSellerLanguage(supabase, businessId)) ?? "en") as
    | "en"
    | "fr";
  const copy = bookingsCopy(lang);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="tf-page-heading">{copy.title}</h1>
      </div>
      <BookingsTabs lang={lang === "fr" ? "fr" : "en"} />
      {children}
    </div>
  );
}
