import { eventsCopy } from "@/lib/events/copy";
import { requireEventsSeller } from "@/lib/events/require-events";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { EventsTabs } from "./events-tabs";

export default async function EventsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { supabase, businessId } = await requireEventsSeller();
  const lang = ((await getBusinessSellerLanguage(supabase, businessId)) ?? "en") as
    | "en"
    | "fr";
  const copy = eventsCopy(lang);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="tf-page-heading">{copy.title}</h1>
      </div>
      <EventsTabs lang={lang === "fr" ? "fr" : "en"} />
      {children}
    </div>
  );
}
