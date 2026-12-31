import { NextResponse, type NextRequest } from "next/server";

import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { sendQuoteWhatsApp } from "@/lib/quotes/messages";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ quoteId: string }> },
) {
  const seller = await requireBookingsSeller();
  const { quoteId } = await context.params;
  const { data } = await seller.supabase
    .from("quotes")
    .select("id, status")
    .eq("id", quoteId)
    .eq("business_id", seller.businessId)
    .maybeSingle();
  if (!data) return NextResponse.json({ ok: false, error: "Quote not found." }, { status: 404 });
  const result = await sendQuoteWhatsApp(quoteId, { resend: data.status === "sent" });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: "Could not send this quote." }, { status: 409 });
  }
  return NextResponse.json({
    ok: true,
    sent: result.sent,
    notDelivered: result.notDelivered,
    link: result.link,
    reason: result.reason,
  });
}
