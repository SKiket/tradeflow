import { refundWindow } from "@/lib/events/refund-window";
import { formatTicketWhen } from "@/lib/events/format";
import { ticketAccessPath, ticketOrderPath } from "@/lib/events/tokens";
import { createAdminClient } from "@/lib/supabase/admin";

export type PublicOrderTicket = {
  id: string;
  ref: string;
  holderName: string;
  status: string;
  typeName: string;
  pricePence: number;
  transferCount: number;
  accessPath: string;
  canTransfer: boolean;
  canRefund: boolean;
  canCancel: boolean;
  refundUntil: string | null;
  refundClosed: boolean;
};

export type PublicTicketOrder = {
  ref: string;
  status: string;
  lang: "en" | "fr";
  eventTitle: string;
  startsAt: string;
  venue: string | null;
  shopName: string;
  tickets: PublicOrderTicket[];
};

export type PublicTicketView = {
  ref: string;
  status: string;
  lang: "en" | "fr";
  holderName: string;
  typeName: string;
  eventTitle: string;
  startsAt: string;
  venue: string | null;
  shopName: string;
  eventCancelled: boolean;
  version: number;
  canTransfer: boolean;
  transferCount: number;
};

export async function loadPublicTicketOrder(input: {
  slug: string;
  orderRef: string;
}): Promise<PublicTicketOrder | null> {
  const admin = createAdminClient();
  const { data: shop } = await admin
    .from("businesses")
    .select("id, name, slug, event_refund_cutoff_hours")
    .eq("slug", input.slug)
    .is("deleted_at", null)
    .maybeSingle();
  if (!shop) return null;
  const { data: order } = await admin
    .from("ticket_orders")
    .select("id, ref, status, buyer_lang, event_id, total_pence")
    .eq("business_id", shop.id)
    .eq("ref", input.orderRef)
    .maybeSingle();
  if (!order) return null;
  const { data: event } = await admin
    .from("events")
    .select("title, starts_at, venue, status")
    .eq("id", order.event_id)
    .maybeSingle();
  if (!event) return null;
  const { data: tickets } = await admin
    .from("tickets")
    .select(
      "id, ref, holder_name, status, ticket_type_id, price_pence, transfer_count, access_token_version",
    )
    .eq("ticket_order_id", order.id)
    .order("created_at", { ascending: true });
  const typeIds = [...new Set((tickets ?? []).map((row) => row.ticket_type_id as string))];
  const { data: types } = typeIds.length
    ? await admin.from("ticket_types").select("id, name").in("id", typeIds)
    : { data: [] };
  const typeName = new Map((types ?? []).map((row) => [row.id as string, row.name as string]));
  const lang = order.buyer_lang === "fr" ? "fr" : "en";
  const window = refundWindow(
    event.starts_at as string,
    Number(shop.event_refund_cutoff_hours ?? 48),
  );
  const paid = order.status === "paid" || order.status === "part_refunded";
  const free = order.status === "free";

  return {
    ref: order.ref as string,
    status: order.status as string,
    lang,
    eventTitle: event.title as string,
    startsAt: event.starts_at as string,
    venue: (event.venue as string | null) ?? null,
    shopName: shop.name as string,
    tickets: (tickets ?? []).map((row) => {
      const price = Number(row.price_pence);
      const valid = row.status === "valid";
      const refundable =
        valid &&
        Number(row.transfer_count) === 0 &&
        paid &&
        price > 0 &&
        window.refundable &&
        event.status !== "cancelled";
      return {
        id: row.id as string,
        ref: row.ref as string,
        holderName: row.holder_name as string,
        status: row.status as string,
        typeName: typeName.get(row.ticket_type_id as string) ?? "",
        pricePence: price,
        transferCount: Number(row.transfer_count),
        accessPath: ticketAccessPath(
          input.slug,
          row.ref as string,
          Number(row.access_token_version),
        ),
        canTransfer: valid && event.status === "published",
        canRefund: refundable,
        canCancel:
          valid &&
          Number(row.transfer_count) === 0 &&
          free &&
          window.refundable &&
          event.status !== "cancelled",
        refundUntil:
          valid && paid && price > 0 && window.refundable
            ? formatTicketWhen(window.deadline.toISOString(), lang)
            : null,
        refundClosed:
          valid &&
          paid &&
          price > 0 &&
          !window.refundable &&
          event.status !== "cancelled",
      };
    }),
  };
}

export async function loadPublicTicket(input: {
  slug: string;
  ticketRef: string;
}): Promise<(PublicTicketView & { businessId: string }) | null> {
  const admin = createAdminClient();
  const { data: shop } = await admin
    .from("businesses")
    .select("id, name, slug")
    .eq("slug", input.slug)
    .is("deleted_at", null)
    .maybeSingle();
  if (!shop) return null;
  const { data: ticket } = await admin
    .from("tickets")
    .select(
      "ref, status, holder_name, holder_lang, ticket_type_id, event_id, access_token_version, transfer_count",
    )
    .eq("business_id", shop.id)
    .eq("ref", input.ticketRef)
    .maybeSingle();
  if (!ticket) return null;
  const { data: event } = await admin
    .from("events")
    .select("title, starts_at, venue, status")
    .eq("id", ticket.event_id)
    .maybeSingle();
  const { data: type } = await admin
    .from("ticket_types")
    .select("name")
    .eq("id", ticket.ticket_type_id)
    .maybeSingle();
  if (!event) return null;
  return {
    businessId: shop.id as string,
    ref: ticket.ref as string,
    status: ticket.status as string,
    lang: ticket.holder_lang === "fr" ? "fr" : "en",
    holderName: ticket.holder_name as string,
    typeName: (type?.name as string) ?? "",
    eventTitle: event.title as string,
    startsAt: event.starts_at as string,
    venue: (event.venue as string | null) ?? null,
    shopName: shop.name as string,
    eventCancelled: event.status === "cancelled",
    version: Number(ticket.access_token_version),
    canTransfer: ticket.status === "valid" && event.status === "published",
    transferCount: Number(ticket.transfer_count),
  };
}

export async function loadConfirmedTicketOrder(input: {
  slug: string;
  sessionId?: string | null;
}): Promise<{ orderRef: string; managePath: string; lang: "en" | "fr" } | null> {
  if (!input.sessionId) return null;
  const admin = createAdminClient();
  const { data: shop } = await admin
    .from("businesses")
    .select("id")
    .eq("slug", input.slug)
    .maybeSingle();
  if (!shop) return null;
  const { data: order } = await admin
    .from("ticket_orders")
    .select("ref, buyer_lang, status")
    .eq("business_id", shop.id)
    .eq("stripe_checkout_session_id", input.sessionId)
    .maybeSingle();
  if (!order) return null;
  return {
    orderRef: order.ref as string,
    managePath: ticketOrderPath(input.slug, order.ref as string),
    lang: order.buyer_lang === "fr" ? "fr" : "en",
  };
}
