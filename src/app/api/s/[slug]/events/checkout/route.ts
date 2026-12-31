import { NextResponse, type NextRequest } from "next/server";

import { purchaseTickets } from "@/lib/events/purchase";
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
    eventId?: unknown;
    items?: unknown;
    name?: unknown;
    phone?: unknown;
    email?: unknown;
    lang?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Could not read that order. Please try again." },
      { status: 400 },
    );
  }

  const lang = resolveLang(
    typeof body.lang === "string"
      ? body.lang
      : (request.headers.get("accept-language") ?? "").split(",")[0],
  );
  const items = Array.isArray(body.items)
    ? body.items
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const rec = item as { ticketTypeId?: unknown; quantity?: unknown };
          return {
            ticketTypeId: typeof rec.ticketTypeId === "string" ? rec.ticketTypeId : "",
            quantity: Number(rec.quantity) || 0,
          };
        })
        .filter((item): item is { ticketTypeId: string; quantity: number } =>
          Boolean(item?.ticketTypeId),
        )
    : [];

  const result = await purchaseTickets({
    slug,
    eventId: typeof body.eventId === "string" ? body.eventId : "",
    items,
    name: typeof body.name === "string" ? body.name : "",
    phone: typeof body.phone === "string" ? body.phone : "",
    email: typeof body.email === "string" ? body.email : "",
    lang,
  });
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: result.error },
      { status: result.status },
    );
  }
  return NextResponse.json({
    ok: true,
    checkoutUrl: result.checkoutUrl,
    confirmed: result.confirmed,
    orderRef: result.orderRef,
    managePath: result.managePath,
    totalPence: result.totalPence,
  });
}
