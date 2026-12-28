import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { quoteParcelRates } from "@/lib/orders/parcel-rates";
import { DispatchPrepError } from "@/lib/orders/shipping-rates";
import { ShippoClientError } from "@/lib/shippo/client";

interface RouteContext {
  params: Promise<{ orderId: string }>;
}

function logQuoteFailure(
  orderId: string,
  error: DispatchPrepError | ShippoClientError,
) {
  const shippo = error instanceof ShippoClientError;
  console.error("[orders/parcel-rates]", {
    orderId,
    parcelSize: error.parcelSize ?? null,
    weightGrams: error.weightGrams ?? null,
    message: error.message,
    shippoStatus: shippo ? error.status : null,
    shippoMessages: shippo ? (error.shippoMessages ?? []) : [],
  });
}

/** Quote courier options for each parcel of a PAID delivery order. */
export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { orderId } = await context.params;

  try {
    const quoted = await quoteParcelRates(auth.supabase, orderId);
    return NextResponse.json({ ok: true, ...quoted });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Order not found") {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    if (error instanceof DispatchPrepError || error instanceof ShippoClientError) {
      logQuoteFailure(orderId, error);
      return NextResponse.json({ ok: false, error: message }, { status: 400 });
    }
    console.error("[orders/parcel-rates] failed", { orderId, message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
