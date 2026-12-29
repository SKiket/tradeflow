import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { confirmCollectTime } from "@/lib/orders/confirm-collect-time";
import { createAdminClient } from "@/lib/supabase/admin";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

/**
 * Confirm the buyer's proposed collection time.
 * Authenticated — order must belong to the seller's shop.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { business, error: businessError } = await resolveActiveOwnedBusiness(
    auth.supabase,
    auth.user.id,
  );
  if (businessError || !business) {
    return NextResponse.json({ error: "Shop not found" }, { status: 404 });
  }

  const { orderId } = await context.params;

  try {
    const { data: owned } = await auth.supabase
      .from("orders")
      .select("id")
      .eq("id", orderId)
      .eq("business_id", business.id)
      .maybeSingle();
    if (!owned) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    let text: string | undefined;
    try {
      const body = (await request.json()) as { text?: unknown };
      if (typeof body?.text === "string") text = body.text;
    } catch {
      text = undefined;
    }
    if (typeof text === "string" && text.trim().length > 300) {
      return NextResponse.json(
        { ok: false, error: "Keep the agreed wording to 300 characters" },
        { status: 400 },
      );
    }

    const outcome = await confirmCollectTime(
      createAdminClient(),
      orderId,
      business.id,
      { text },
    );
    if (outcome.ok) {
      return NextResponse.json(outcome);
    }
    if (outcome.reason === "not_found") {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    if (outcome.reason === "invalid_text") {
      return NextResponse.json(
        { ok: false, error: "Enter the place or time you agree" },
        { status: 400 },
      );
    }
    if (outcome.reason === "not_confirmable") {
      return NextResponse.json(
        { ok: false, error: "This time cannot be confirmed now" },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { ok: false, error: outcome.error ?? "Could not confirm this time" },
      { status: 500 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[orders/confirm-collect-time] failed", { orderId, message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
