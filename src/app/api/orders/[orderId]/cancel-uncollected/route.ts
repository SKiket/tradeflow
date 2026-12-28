import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { cancelUncollectedOrder } from "@/lib/orders/cancel-uncollected-order";
import { createAdminClient } from "@/lib/supabase/admin";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

/**
 * Cancel and fully refund a ready collect order after collect_by has passed.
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

    const outcome = await cancelUncollectedOrder(
      createAdminClient(),
      orderId,
      business.id,
    );
    if (outcome.ok) {
      return NextResponse.json(outcome);
    }
    if (outcome.reason === "not_found") {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    if (outcome.reason === "not_cancellable") {
      return NextResponse.json(
        { ok: false, error: "This order cannot be cancelled now" },
        { status: 400 },
      );
    }
    return NextResponse.json(
      { ok: false, error: outcome.error ?? "Could not cancel this order" },
      { status: 500 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[orders/cancel-uncollected] failed", { orderId, message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
