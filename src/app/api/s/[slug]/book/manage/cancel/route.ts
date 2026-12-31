import { NextResponse, type NextRequest } from "next/server";

import { cancelBooking } from "@/lib/bookings/cancel-booking";
import {
  bookingRefParam,
  hasBookingManageAccess,
} from "@/lib/bookings/manage-token";
import { loadPublicBookingShop } from "@/lib/bookings/public-shop";
import { limitBookingManage } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  let body: { ref?: unknown; t?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read that request." }, { status: 400 });
  }

  const bookingRef = bookingRefParam(body.ref);
  const limited = await limitBookingManage(request, bookingRef, "api");
  if (limited) return limited;

  const token = typeof body.t === "string" ? body.t : "";
  const allowed = await hasBookingManageAccess({ slug, bookingRef, token });
  if (!allowed) {
    return NextResponse.json({ ok: false, error: "Booking not found." }, { status: 404 });
  }

  const shop = await loadPublicBookingShop(slug);
  if (!shop) {
    return NextResponse.json({ ok: false, error: "Booking not found." }, { status: 404 });
  }

  const admin = createAdminClient();
  const { data: booking } = await admin
    .from("bookings")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("booking_ref", bookingRef)
    .maybeSingle();
  if (!booking) {
    return NextResponse.json({ ok: false, error: "Booking not found." }, { status: 404 });
  }

  const result = await cancelBooking({
    bookingId: booking.id as string,
    cancelledBy: "buyer",
    businessId: shop.businessId,
  });
  return NextResponse.json({
    ok: result.ok,
    action: result.action,
    refundPence: result.refundPence,
    refundStatus: result.refundStatus,
  });
}
