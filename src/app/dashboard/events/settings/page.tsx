import { requireEventsSeller } from "@/lib/events/require-events";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { EventSettingsClient } from "./settings-client";

export default async function EventSettingsPage() {
  const seller = await requireEventsSeller();
  const lang = (await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ?? "en";
  return (
    <EventSettingsClient
      lang={lang === "fr" ? "fr" : "en"}
      cutoffHours={seller.refundCutoffHours}
    />
  );
}
