import { NextResponse, type NextRequest } from "next/server";

import { listPublicSlots } from "@/lib/bookings/public-slots";
import { limitRequest } from "@/lib/rate-limit";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const limited = await limitRequest(request, "bookingSlots");
  if (limited) return limited;

  const { slug } = await context.params;
  const url = request.nextUrl;
  const result = await listPublicSlots({
    slug,
    serviceId: url.searchParams.get("serviceId") ?? "",
    fromDate: url.searchParams.get("from") ?? undefined,
    toDate: url.searchParams.get("to") ?? undefined,
    quoteRef: url.searchParams.get("quoteRef"),
    quoteToken: url.searchParams.get("quoteToken"),
  });
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error },
      { status: result.status },
    );
  }
  return NextResponse.json(
    { ok: true, timezone: result.timezone, days: result.days },
    {
      headers: {
        "Cache-Control": "public, max-age=10",
      },
    },
  );
}
