import { notFound } from "next/navigation";

import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { shopYmd } from "@/lib/bookings/seller-time";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { expireQuoteIfNeeded } from "@/lib/quotes/expire";
import { quoteWhatsAppWouldSend } from "@/lib/quotes/messages";
import { quoteAccessUrl } from "@/lib/quotes/quote-token";
import { validDaysFromQuote } from "@/lib/quotes/seller-quotes";
import { penceToPoundsInput } from "@/lib/orders/display";
import { createAdminClient } from "@/lib/supabase/admin";

import { QuoteFormClient } from "../quote-form-client";

export default async function QuoteDetailPage({
  params,
}: {
  params: Promise<{ quoteId: string }>;
}) {
  const seller = await requireBookingsSeller();
  const { quoteId } = await params;
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const { data: quote } = await seller.supabase
    .from("quotes")
    .select(
      "id, quote_ref, status, title, notes, duration_minutes, deposit_type, deposit_value, total_pence, valid_until, buyer_name, buyer_phone_e164, buyer_lang, customer_id, booking_id, created_at, updated_at",
    )
    .eq("id", quoteId)
    .eq("business_id", seller.businessId)
    .maybeSingle();
  if (!quote) notFound();
  const status = await expireQuoteIfNeeded(createAdminClient(), {
    id: quote.id as string,
    status: quote.status as string,
    valid_until: (quote.valid_until as string | null) ?? null,
  });
  const { data: lines } = await seller.supabase
    .from("quote_lines")
    .select("description, quantity, unit_price_pence, position")
    .eq("quote_id", quoteId)
    .order("position", { ascending: true });
  const { data: customers } = await seller.supabase
    .from("customers")
    .select("id, name, phone_e164")
    .eq("business_id", seller.businessId)
    .is("deleted_at", null)
    .order("name")
    .limit(200);
  const { data: business } = await seller.supabase
    .from("businesses")
    .select("slug")
    .eq("id", seller.businessId)
    .maybeSingle();

  let bookingHref: string | null = null;
  if (quote.booking_id) {
    const { data: booking } = await seller.supabase
      .from("bookings")
      .select("starts_at")
      .eq("id", quote.booking_id)
      .maybeSingle();
    if (booking?.starts_at) {
      bookingHref = `/dashboard/bookings?date=${shopYmd(new Date(booking.starts_at as string), seller.timezone)}`;
    } else {
      bookingHref = "/dashboard/bookings";
    }
  }

  const slug = (business?.slug as string | undefined) ?? "";
  const publicLink =
    status === "sent" && slug ? quoteAccessUrl(slug, quote.quote_ref as string) : null;
  const showNotDelivered =
    status === "sent" && quote.buyer_phone_e164
      ? !(await quoteWhatsAppWouldSend({
          supabase: createAdminClient(),
          businessId: seller.businessId,
          phone: quote.buyer_phone_e164 as string,
          language: quote.buyer_lang === "fr" ? "fr" : "en",
        }))
      : false;

  return (
    <QuoteFormClient
      lang={lang}
      quoteId={quote.id as string}
      status={status}
      defaultValidDays={seller.quoteValidDays === 7 || seller.quoteValidDays === 30 ? seller.quoteValidDays : 14}
      customers={(customers ?? []) as { id: string; name: string | null; phone_e164: string }[]}
      bookingHref={bookingHref}
      publicLink={publicLink}
      showNotDelivered={showNotDelivered}
      initial={{
        customerId: (quote.customer_id as string | null) ?? "",
        buyerName: (quote.buyer_name as string | null) ?? "",
        buyerPhone: (quote.buyer_phone_e164 as string | null) ?? "",
        buyerLang: quote.buyer_lang === "fr" ? "fr" : "en",
        title: quote.title as string,
        notes: (quote.notes as string | null) ?? "",
        durationMinutes: String(quote.duration_minutes),
        depositType: quote.deposit_type as "none" | "fixed" | "percent",
        depositValue:
          quote.deposit_type === "fixed"
            ? penceToPoundsInput(Number(quote.deposit_value))
            : String(quote.deposit_value),
        validDays: validDaysFromQuote(
          {
            valid_until: (quote.valid_until as string | null) ?? null,
            created_at: quote.created_at as string,
            updated_at: quote.updated_at as string,
          },
          seller.quoteValidDays,
        ),
        lines: (lines ?? []).map((line) => ({
          description: line.description as string,
          quantity: String(line.quantity),
          unitPounds: penceToPoundsInput(Number(line.unit_price_pence)),
        })),
      }}
    />
  );
}
