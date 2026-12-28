import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { extendOrderCollectBy } from "@/lib/orders/ready-for-collection";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

/**
 * Extend a ready collect order's collect-by date by 7 days.
 * Authenticated — order must belong to the seller's shop. Buyer is not messaged.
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
    const outcome = await extendOrderCollectBy(
      auth.supabase,
      orderId,
      business.id,
    );

    switch (outcome.action) {
      case "extended":
        return NextResponse.json({ ok: true, ...outcome });
      case "not_found":
        return NextResponse.json({ error: "Order not found" }, { status: 404 });
      case "not_collect_order":
        return NextResponse.json(
          {
            ok: false,
            error: "Only collect-in-person orders can be extended",
            orderId: outcome.orderId,
            deliveryMethod: outcome.deliveryMethod,
          },
          { status: 400 },
        );
      case "not_ready":
        return NextResponse.json(
          {
            ok: false,
            error: "This order is not ready for collection yet",
            orderId: outcome.orderId,
          },
          { status: 400 },
        );
      case "invalid_status":
        return NextResponse.json(
          {
            ok: false,
            error: `Cannot extend collection in status ${outcome.status}`,
            orderId: outcome.orderId,
            status: outcome.status,
          },
          { status: 400 },
        );
      case "unavailable":
        return NextResponse.json(
          {
            ok: false,
            error: "Collection deadline is not available yet",
            orderId: outcome.orderId,
          },
          { status: 400 },
        );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[orders/extend-collect-by] failed", { orderId, message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
