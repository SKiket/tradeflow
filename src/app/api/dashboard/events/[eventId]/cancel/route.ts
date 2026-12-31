import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { cancelSellerEvent } from "@/lib/events/cancel-event";
import { isEventsEnabled } from "@/lib/events/feature-flag";

type RouteParams = { params: Promise<{ eventId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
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
  const result = await cancelSellerEvent({
    eventId,
    businessId: business.id,
  });
  if (!result.ok && result.action === "missing") {
    return NextResponse.json({ error: "Event not found." }, { status: 404 });
  }
  return NextResponse.json(result);
}
