import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { BookingSettingsClient } from "./settings-client";

export default async function BookingSettingsPage() {
  const seller = await requireBookingsSeller();
  const lang = (await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ?? "en";
  return (
    <BookingSettingsClient
      lang={lang === "fr" ? "fr" : "en"}
      businessId={seller.businessId}
      timezone={seller.timezone}
      minNoticeMinutes={seller.minNoticeMinutes}
      maxAdvanceDays={seller.maxAdvanceDays}
      slotStepMinutes={seller.slotStepMinutes}
      freeCancelHours={seller.freeCancelHours}
      policyNote={seller.policyNote}
      quoteValidDays={seller.quoteValidDays}
    />
  );
}
