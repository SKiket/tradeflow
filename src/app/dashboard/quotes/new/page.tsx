import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";

import { QuoteFormClient } from "../quote-form-client";

export default async function NewQuotePage() {
  const seller = await requireBookingsSeller();
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const { data: customers } = await seller.supabase
    .from("customers")
    .select("id, name, phone_e164")
    .eq("business_id", seller.businessId)
    .is("deleted_at", null)
    .order("name")
    .limit(200);
  return (
    <QuoteFormClient
      lang={lang}
      status="draft"
      defaultValidDays={seller.quoteValidDays === 7 || seller.quoteValidDays === 30 ? seller.quoteValidDays : 14}
      customers={(customers ?? []) as { id: string; name: string | null; phone_e164: string }[]}
    />
  );
}
