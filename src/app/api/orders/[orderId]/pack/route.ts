import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { packOrder } from "@/lib/orders/pack-order";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { orderId } = await context.params;

  let body: { parcels?: unknown } = {};
  try {
    const text = await request.text();
    if (text.trim()) {
      body = JSON.parse(text) as typeof body;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const result = await packOrder({
    supabase: auth.supabase,
    orderId,
    parcels: body.parcels,
  });
  if (!result.ok) {
    const status = result.error === "Order not found." ? 404 : 400;
    return NextResponse.json({ ok: false, error: result.error, orderId }, { status });
  }
  return NextResponse.json(result);
}
