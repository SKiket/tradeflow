import { notFound } from "next/navigation";

import { eventsCopy } from "@/lib/events/copy";
import { requireEventsSeller } from "@/lib/events/require-events";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { CheckInClient } from "../../check-in-client";

export default async function EventCheckInPage({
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
    .select("id, title")
    .eq("id", eventId)
    .eq("business_id", seller.businessId)
    .maybeSingle();
  if (!event) notFound();

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h2 className="text-lg font-medium">{copy.checkInTitle}</h2>
      <p className="text-sm text-muted-foreground">{event.title as string}</p>
      <CheckInClient
        lang={lang === "fr" ? "fr" : "en"}
        businessId={seller.businessId}
        userId={seller.user.id}
      />
    </div>
  );
}
