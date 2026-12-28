import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { buyLabelsForOrder } from "@/lib/orders/buy-labels";
import {
  parseRateChoices,
  type RateChoice,
} from "@/lib/orders/buy-order-labels";
import { labelCopy } from "@/lib/orders/label-copy";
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
  const body = (await request.json().catch(() => null)) as {
    rateChoices?: unknown;
    confirmExtraPence?: unknown;
  } | null;
  let rateChoices: RateChoice[] | undefined;
  if (body?.rateChoices !== undefined) {
    const parsed = parseRateChoices(body.rateChoices);
    if (!parsed) {
      const message = labelCopy(lang).choiceInvalid;
      return NextResponse.json(
        { orderId, ok: false, reason: message, message, manualDispatch: true },
        { status: 400 },
      );
    }
    rateChoices = parsed;
  }
  const result = await buyLabelsForOrder({
    supabase: auth.supabase,
    orderId,
    lang,
    rateChoices,
    confirmExtraPence:
      typeof body?.confirmExtraPence === "number" &&
      Number.isInteger(body.confirmExtraPence)
        ? body.confirmExtraPence
        : undefined,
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
