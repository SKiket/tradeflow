import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { isEventsEnabled } from "@/lib/events/feature-flag";
import type { EventDraft } from "@/lib/events/input";
import { saveSellerEvent } from "@/lib/events/seller-events";

type RouteParams = { params: Promise<{ eventId: string }> };

export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const { eventId } = await params;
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
    .select("feature_flags")
    .eq("id", business.id)
    .maybeSingle();
  if (!shop || !isEventsEnabled(shop.feature_flags)) {
    return NextResponse.json({ error: "Events are turned off." }, { status: 403 });
  }

  let body: EventDraft;
  try {
    body = (await request.json()) as EventDraft;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const result = await saveSellerEvent(auth.supabase, {
    businessId: business.id,
    eventId,
    draft: body,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({ eventId: result.eventId });
}
