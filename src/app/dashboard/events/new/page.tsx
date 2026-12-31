import { shopHm, shopYmd } from "@/lib/bookings/seller-time";
import { emptyTicketTypeDraft } from "@/lib/events/input";
import { requireEventsSeller } from "@/lib/events/require-events";
import { EVENT_TIMEZONE } from "@/lib/events/types";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { EventForm } from "../event-form";

export default async function NewEventPage() {
  const seller = await requireEventsSeller();
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const start = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  return (
    <EventForm
      lang={lang === "fr" ? "fr" : "en"}
      initial={{
        title: "",
        venue: "",
        description: "",
        startDate: shopYmd(start, EVENT_TIMEZONE),
        startTime: shopHm(start, EVENT_TIMEZONE),
        endTime: "",
        ticketTypes: [emptyTicketTypeDraft()],
      }}
    />
  );
}
