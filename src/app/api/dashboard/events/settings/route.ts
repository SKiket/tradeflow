import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { isEventsEnabled } from "@/lib/events/feature-flag";
import { isRefundCutoffHours } from "@/lib/events/types";

export async function POST(request: NextRequest) {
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

  let body: { cutoffHours?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const hours = Number(body.cutoffHours);
  if (!isRefundCutoffHours(hours)) {
    return NextResponse.json({ error: "Choose a refund window." }, { status: 400 });
  }

  const { error } = await auth.supabase
    .from("businesses")
    .update({ event_refund_cutoff_hours: hours })
    .eq("id", business.id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
