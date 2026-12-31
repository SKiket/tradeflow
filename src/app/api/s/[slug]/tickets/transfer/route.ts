import { NextResponse, type NextRequest } from "next/server";

import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { loadPublicTicket } from "@/lib/events/buyer-pages";
import { ticketRefParam } from "@/lib/events/format";
import { loadPublicTicketShop } from "@/lib/events/public-events";
import {
  hasTicketAccess,
  hasTicketOrderAccess,
  ticketOrderRefParam,
} from "@/lib/events/tokens";
import { transferBuyerTicket } from "@/lib/events/transfer";
import { resolveLang } from "@/lib/i18n";
import { limitBookingManage } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  let body: {
    ticketId?: unknown;
    ticketRef?: unknown;
    orderRef?: unknown;
    t?: unknown;
    name?: unknown;
    phone?: unknown;
    lang?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read that request." }, { status: 400 });
  }

  const token = typeof body.t === "string" ? body.t : "";
  const lang = resolveLang(typeof body.lang === "string" ? body.lang : "en");
  const copy = ticketBuyerCopy(lang);
  const shop = await loadPublicTicketShop(slug);
  if (!shop) {
    return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
  }

  const admin = createAdminClient();
  let ticketId = typeof body.ticketId === "string" ? body.ticketId : "";
  const ticketRef = ticketRefParam(body.ticketRef);
  const orderRef = ticketOrderRefParam(body.orderRef);
  const limited = await limitBookingManage(
    request,
    ticketRef || orderRef,
    "api",
  );
  if (limited) return limited;

  if (orderRef) {
    const allowed = await hasTicketOrderAccess({ slug, orderRef, token });
    if (!allowed) {
      return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
    }
    const { data: order } = await admin
      .from("ticket_orders")
      .select("id")
      .eq("business_id", shop.businessId)
      .eq("ref", orderRef)
      .maybeSingle();
    if (!order || !ticketId) {
      return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
    }
    const { data: ticket } = await admin
      .from("tickets")
      .select("id")
      .eq("id", ticketId)
      .eq("ticket_order_id", order.id)
      .maybeSingle();
    if (!ticket) {
      return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
    }
  } else {
    const ticket = ticketRef ? await loadPublicTicket({ slug, ticketRef }) : null;
    if (!ticket) {
      return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
    }
    const allowed = await hasTicketAccess({
      slug,
      ticketRef,
      version: ticket.version,
      token,
    });
    if (!allowed) {
      return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
    }
    const { data: row } = await admin
      .from("tickets")
      .select("id")
      .eq("business_id", shop.businessId)
      .eq("ref", ticketRef)
      .maybeSingle();
    ticketId = (row?.id as string) ?? "";
  }

  if (!ticketId) {
    return NextResponse.json({ ok: false, error: copy.invalidLink }, { status: 404 });
  }

  const result = await transferBuyerTicket({
    ticketId,
    toName: typeof body.name === "string" ? body.name : "",
    toPhone: typeof body.phone === "string" ? body.phone : "",
    toLang: lang,
  });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true, version: result.version });
}
