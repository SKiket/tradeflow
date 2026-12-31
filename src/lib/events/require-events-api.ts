import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { isEventsEnabled } from "@/lib/events/feature-flag";

export async function requireEventsApi(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return { ok: false as const, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const { business } = await resolveActiveOwnedBusiness(auth.supabase, auth.user.id);
  if (!business) {
    return { ok: false as const, response: NextResponse.json({ error: "No shop" }, { status: 403 }) };
  }
  const { data: shop } = await auth.supabase
    .from("businesses")
    .select("feature_flags")
    .eq("id", business.id)
    .maybeSingle();
  if (!shop || !isEventsEnabled(shop.feature_flags)) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Events are turned off." }, { status: 403 }),
    };
  }
  return {
    ok: true as const,
    supabase: auth.supabase,
    userId: auth.user.id,
    businessId: business.id as string,
  };
}
