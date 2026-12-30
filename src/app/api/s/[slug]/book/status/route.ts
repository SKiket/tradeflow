import { NextResponse, type NextRequest } from "next/server";

import { loadConfirmedBooking } from "@/lib/bookings/confirmed";
import { limitRequest } from "@/lib/rate-limit";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const limited = await limitRequest(request, "bookingPage");
  if (limited) return limited;

  const { slug } = await context.params;
  const sessionId = request.nextUrl.searchParams.get("session_id");
  const bookingRef = request.nextUrl.searchParams.get("booking_ref");
  const booking = await loadConfirmedBooking({ slug, sessionId, bookingRef });
  if (!booking) {
    return NextResponse.json({ ok: false, error: "Booking not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, booking });
}
