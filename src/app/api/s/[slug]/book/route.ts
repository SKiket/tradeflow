import { NextResponse, type NextRequest } from "next/server";

import { createBuyerBooking } from "@/lib/bookings/create-booking";
import { resolveLang } from "@/lib/i18n";
import { limitRequest } from "@/lib/rate-limit";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const limited = await limitRequest(request, [
    "bookingCreateMinute",
    "bookingCreateHour",
  ]);
  if (limited) return limited;

  const { slug } = await context.params;
  let body: {
    serviceId?: unknown;
    startsAt?: unknown;
    name?: unknown;
    phone?: unknown;
    note?: unknown;
    lang?: unknown;
    quoteRef?: unknown;
    quoteToken?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Could not read that booking. Please try again." },
      { status: 400 },
    );
  }

  const lang = resolveLang(
    typeof body.lang === "string"
      ? body.lang
      : (request.headers.get("accept-language") ?? "").split(",")[0],
  );
  const result = await createBuyerBooking({
    slug,
    serviceId: typeof body.serviceId === "string" ? body.serviceId : "",
    startsAt: typeof body.startsAt === "string" ? body.startsAt : "",
    name: typeof body.name === "string" ? body.name : "",
    phone: typeof body.phone === "string" ? body.phone : "",
    note: typeof body.note === "string" ? body.note : "",
    lang,
    quoteRef: typeof body.quoteRef === "string" ? body.quoteRef : "",
    quoteToken: typeof body.quoteToken === "string" ? body.quoteToken : "",
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        ...(result.slots ? { slots: result.slots } : {}),
      },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    checkoutUrl: result.checkoutUrl,
    confirmed: result.confirmed,
    bookingRef: result.bookingRef,
    dueNowPence: result.dueNowPence,
    balancePence: result.balancePence,
  });
}
