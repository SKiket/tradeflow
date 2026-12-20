import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { packAll } from "@/lib/orders/pack-order";

export async function POST(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { orderIds?: unknown } = {};
  try {
    const text = await request.text();
    if (text.trim()) {
      body = JSON.parse(text) as typeof body;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  let orderIds: string[] | undefined;
  if (body.orderIds !== undefined) {
    if (
      !Array.isArray(body.orderIds) ||
      body.orderIds.some((id) => typeof id !== "string" || !id.trim())
    ) {
      return NextResponse.json(
        { ok: false, error: "orderIds must be a list of order ids." },
        { status: 400 },
      );
    }
    orderIds = body.orderIds.map((id) => String(id).trim());
  }

  const result = await packAll({ supabase: auth.supabase, orderIds });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  }
  return NextResponse.json(result);
}
