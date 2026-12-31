import { NextResponse, type NextRequest } from "next/server";

import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { voidQuote } from "@/lib/quotes/seller-quotes";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ quoteId: string }> },
) {
  const seller = await requireBookingsSeller();
  const { quoteId } = await context.params;
  const result = await voidQuote({
    supabase: seller.supabase,
    businessId: seller.businessId,
    quoteId,
  });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
