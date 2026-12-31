import { NextResponse, type NextRequest } from "next/server";

import { doorCheckIn } from "@/lib/events/check-in";
import { loadDoorEvent } from "@/lib/events/door";
import { limitDoorCheckIn } from "@/lib/rate-limit";

type RouteParams = { params: Promise<{ eventId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { eventId } = await params;
  const limited = await limitDoorCheckIn(request, eventId, "api");
  if (limited) return limited;

  let body: { ref?: unknown; t?: unknown } = {};
  try {
    body = (await request.json()) as { ref?: unknown; t?: unknown };
  } catch {
    body = {};
  }
  const queryToken = request.nextUrl.searchParams.get("t") ?? "";
  const token =
    (typeof body.t === "string" && body.t) || queryToken;

  const door = await loadDoorEvent(eventId, token);
  if (!door) {
    return NextResponse.json(
      { ok: false, result: "door_disabled", holder_name: null, ticket_type_name: null },
      { status: 403 },
    );
  }

  const outcome = await doorCheckIn({ eventId, payload: body.ref });
  const counts = await loadDoorEvent(eventId, token);
  return NextResponse.json({
    ok: outcome.result === "ok",
    ...outcome,
    checkedIn: counts?.checkedIn ?? door.checkedIn,
    total: counts?.total ?? door.total,
  });
}
