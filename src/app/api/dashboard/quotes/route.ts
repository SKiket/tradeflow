import { NextResponse, type NextRequest } from "next/server";

import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { saveQuoteDraft } from "@/lib/quotes/seller-quotes";
import type { QuoteDraftInput } from "@/lib/quotes/types";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  const seller = await requireBookingsSeller();
  let body: QuoteDraftInput & { quoteId?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read that quote." }, { status: 400 });
  }
  const result = await saveQuoteDraft({
    supabase: seller.supabase,
    admin: createAdminClient(),
    businessId: seller.businessId,
    quoteId: typeof body.quoteId === "string" ? body.quoteId : null,
    draft: body,
  });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, quoteId: result.quoteId });
}
