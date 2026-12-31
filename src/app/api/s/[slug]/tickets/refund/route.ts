import { NextResponse, type NextRequest } from "next/server";

import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { loadPublicTicketShop } from "@/lib/events/public-events";
import { refundBuyerTicket } from "@/lib/events/refund-ticket";
import {
  hasTicketOrderAccess,
  ticketOrderRefParam,
} from "@/lib/events/tokens";
import { limitBookingManage } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  let body: { ref?: unknown; t?: unknown; ticketId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read that request." }, { status: 400 });
  }

  const orderRef = ticketOrderRefParam(body.ref);
  const limited = await limitBookingManage(request, orderRef, "api");
  if (limited) return limited;
  const token = typeof body.t === "string" ? body.t : "";
  const allowed = await hasTicketOrderAccess({ slug, orderRef, token });
  const shop = await loadPublicTicketShop(slug);
  const copy = ticketBuyerCopy("en");
  if (!allowed || !shop) {
    return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
  }

  const ticketId = typeof body.ticketId === "string" ? body.ticketId : "";
  const admin = createAdminClient();
  const { data: order } = await admin
    .from("ticket_orders")
    .select("id, buyer_lang")
    .eq("business_id", shop.businessId)
    .eq("ref", orderRef)
    .maybeSingle();
  const langCopy = ticketBuyerCopy(order?.buyer_lang === "fr" ? "fr" : "en");
  if (!order || !ticketId) {
    return NextResponse.json({ ok: false, error: langCopy.invalidLink }, { status: 404 });
  }
  const { data: ticket } = await admin
    .from("tickets")
    .select("id")
    .eq("id", ticketId)
    .eq("ticket_order_id", order.id)
    .maybeSingle();
  if (!ticket) {
    return NextResponse.json({ ok: false, error: langCopy.invalidLink }, { status: 404 });
  }

  const result = await refundBuyerTicket({
    ticketId,
    businessId: shop.businessId,
  });
  if (!result.ok && result.reason === "window_closed") {
    return NextResponse.json(
      { ok: false, error: langCopy.refundClosed(shop.name) },
      { status: 409 },
    );
  }
  if (!result.ok && result.reason === "transferred") {
    return NextResponse.json(
      { ok: false, error: langCopy.notValid },
      { status: 409 },
    );
  }
  if (!result.ok && result.action === "refund_failed") {
    return NextResponse.json(
      { ok: false, error: langCopy.refundFailed },
      { status: 502 },
    );
  }
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, error: langCopy.loadError },
      { status: 409 },
    );
  }
  return NextResponse.json({
    ok: true,
    action: result.action,
    refundPence: result.refundPence,
    refundStatus: result.refundStatus,
  });
}
