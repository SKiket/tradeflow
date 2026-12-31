import { NextResponse, type NextRequest } from "next/server";

import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { reviseQuote } from "@/lib/quotes/seller-quotes";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ quoteId: string }> },
) {
  const seller = await requireBookingsSeller();
  const { quoteId } = await context.params;
  const result = await reviseQuote({
    supabase: seller.supabase,
    admin: createAdminClient(),
    businessId: seller.businessId,
    quoteId,
  });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, quoteId: result.quoteId });
}
