import { NextResponse, type NextRequest } from "next/server";

import { requireEventsApi } from "@/lib/events/require-events-api";
import { doorUrl } from "@/lib/events/tokens";

type RouteParams = { params: Promise<{ eventId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { eventId } = await params;
  const seller = await requireEventsApi(request);
  if (!seller.ok) return seller.response;

  let body: { action?: unknown };
  try {
    body = (await request.json()) as { action?: unknown };
  } catch {
    return NextResponse.json({ error: "Could not read that request." }, { status: 400 });
  }
  const action = typeof body.action === "string" ? body.action : "";

  const { data: event } = await seller.supabase
    .from("events")
    .select("id, door_link_version")
    .eq("id", eventId)
    .eq("business_id", seller.businessId)
    .maybeSingle();
  if (!event) {
    return NextResponse.json({ error: "Event not found." }, { status: 404 });
  }

  const current = Number(event.door_link_version ?? 0);
  let next = current;
  if (action === "on") next = current >= 1 ? current : 1;
  else if (action === "rotate") next = current + 1;
  else if (action === "off") next = 0;
  else {
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }

  const { error } = await seller.supabase
    .from("events")
    .update({ door_link_version: next })
    .eq("id", eventId)
    .eq("business_id", seller.businessId);
  if (error) {
    return NextResponse.json({ error: "Could not update the door link." }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    doorLinkVersion: next,
    url: next >= 1 ? doorUrl(eventId, next) : null,
  });
}
