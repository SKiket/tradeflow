import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { retryBookingRefund } from "@/lib/bookings/cancel-booking";
import { isBookingsEnabled } from "@/lib/bookings/feature-flag";

type RouteParams = { params: Promise<{ bookingId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { bookingId } = await params;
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

  const { data: booking } = await auth.supabase
    .from("bookings")
    .select("id")
    .eq("id", bookingId)
    .eq("business_id", business.id)
    .maybeSingle();
  if (!booking) {
    return NextResponse.json({ error: "Booking not found" }, { status: 404 });
  }

  const result = await retryBookingRefund({
    bookingId,
    businessId: business.id,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: "Could not refund that booking.", refundStatus: result.refundStatus },
      { status: 400 },
    );
  }
  return NextResponse.json({
    ok: true,
    action: result.action,
    refundPence: result.refundPence,
    refundStatus: result.refundStatus,
  });
}
