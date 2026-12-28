import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { planLimitMessage, resolvePackLang } from "@/lib/orders/pack-copy";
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
    const error = result.planLimit
      ? planLimitMessage(
          result.planLimit,
          resolvePackLang(request.headers.get("accept-language")),
        )
      : result.error;
    return NextResponse.json({ ok: false, error, orderId }, { status });
  }
  return NextResponse.json(result);
}
