import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { collectOrder } from "@/lib/orders/dispatch-order";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

/**
 * Mark a PAID collect-in-person order as DELIVERED and notify the buyer.
 * Authenticated — seller must own the order (enforced by RLS).
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { orderId } = await context.params;

  try {
    const outcome = await collectOrder(auth.supabase, orderId);

    switch (outcome.action) {
      case "collected":
        return NextResponse.json({ ok: true, ...outcome });
      case "already_collected":
        return NextResponse.json({
          ok: true,
          action: "no_op",
          reason: "already_collected",
          orderId: outcome.orderId,
          orderRef: outcome.orderRef,
        });
      case "not_collect_order":
        return NextResponse.json(
          {
            ok: false,
            error: "Only collect-in-person orders can be marked as collected",
            orderId: outcome.orderId,
            deliveryMethod: outcome.deliveryMethod,
          },
          { status: 400 },
        );
      case "invalid_status":
        return NextResponse.json(
          {
            ok: false,
            error: `Cannot collect order in status ${outcome.status}`,
            orderId: outcome.orderId,
            status: outcome.status,
          },
          { status: 400 },
        );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "ORDER_NOT_FOUND") {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    console.error("[orders/collect] failed", { orderId, message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
