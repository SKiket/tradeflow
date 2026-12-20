import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { buyLabelsForOrder } from "@/lib/orders/buy-labels";
import { resolvePackLang } from "@/lib/orders/pack-copy";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { orderId } = await context.params;
  const lang = resolvePackLang(request.headers.get("accept-language"));
  const result = await buyLabelsForOrder({
    supabase: auth.supabase,
    orderId,
    lang,
  });
  if (!result.ok) {
    const status = result.reason?.includes("not found") ||
      result.reason?.includes("introuvable")
      ? 404
      : 400;
    return NextResponse.json(result, { status });
  }
  return NextResponse.json(result);
}
