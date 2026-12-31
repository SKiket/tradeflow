import { NextResponse, type NextRequest } from "next/server";

import { ownerUndoCheckIn } from "@/lib/events/check-in";
import { requireEventsApi } from "@/lib/events/require-events-api";

type RouteParams = { params: Promise<{ eventId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { eventId } = await params;
  const seller = await requireEventsApi(request);
  if (!seller.ok) return seller.response;

  let body: { ref?: unknown };
  try {
    body = (await request.json()) as { ref?: unknown };
  } catch {
    return NextResponse.json({ error: "Could not read that request." }, { status: 400 });
  }

  const outcome = await ownerUndoCheckIn({
    supabase: seller.supabase,
    eventId,
    userId: seller.userId,
    payload: body.ref,
  });
  return NextResponse.json({ ok: outcome.result === "ok", ...outcome });
}
