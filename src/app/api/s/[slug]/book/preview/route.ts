import { NextResponse, type NextRequest } from "next/server";

import { previewBookingAmount } from "@/lib/bookings/create-booking";
import { limitRequest } from "@/lib/rate-limit";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const limited = await limitRequest(request, "bookingSlots");
  if (limited) return limited;

  const { slug } = await context.params;
  let body: { serviceId?: unknown; phone?: unknown; quoteRef?: unknown; quoteToken?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Could not check the amount. Please try again." },
      { status: 400 },
    );
  }

  const result = await previewBookingAmount({
    slug,
    serviceId: typeof body.serviceId === "string" ? body.serviceId : "",
    phone: typeof body.phone === "string" ? body.phone : "",
    quoteRef: typeof body.quoteRef === "string" ? body.quoteRef : "",
    quoteToken: typeof body.quoteToken === "string" ? body.quoteToken : "",
  });
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error },
      { status: result.status },
    );
  }
  return NextResponse.json({
    ok: true,
    pricePence: result.pricePence,
    dueNowPence: result.dueNowPence,
    balancePence: result.balancePence,
  });
}
