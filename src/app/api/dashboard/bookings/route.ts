import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { isBookingsEnabled } from "@/lib/bookings/feature-flag";
import { createManualBooking } from "@/lib/bookings/manual-booking";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { business } = await resolveActiveOwnedBusiness(auth.supabase, auth.user.id);
  if (!business) {
    return NextResponse.json({ error: "No shop" }, { status: 403 });
  }

  const { data: shop } = await auth.supabase
    .from("businesses")
    .select("id, feature_flags")
    .eq("id", business.id)
    .maybeSingle();
  if (!shop || !isBookingsEnabled(shop.feature_flags)) {
    return NextResponse.json({ error: "Bookings are turned off." }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const result = await createManualBooking(auth.supabase, createAdminClient(), {
    businessId: business.id,
    serviceId: String(body.serviceId ?? ""),
    startsAt: String(body.startsAt ?? ""),
    customerId: typeof body.customerId === "string" ? body.customerId : null,
    buyerName: String(body.buyerName ?? ""),
    buyerPhone: String(body.buyerPhone ?? ""),
    overrideHours: body.overrideHours === true,
    notes: typeof body.notes === "string" ? body.notes : null,
    sendConfirmation: body.sendConfirmation !== false,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({
    bookingId: result.bookingId,
    bookingRef: result.bookingRef,
  });
}
