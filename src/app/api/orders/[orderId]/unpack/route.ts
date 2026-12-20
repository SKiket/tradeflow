import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { unpackOrder } from "@/lib/orders/pack-order";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { orderId } = await context.params;
  const result = await unpackOrder({ supabase: auth.supabase, orderId });
  if (!result.ok) {
    const status = result.error === "Order not found." ? 404 : 400;
    return NextResponse.json({ ok: false, error: result.error, orderId }, { status });
  }
  return NextResponse.json(result);
}
