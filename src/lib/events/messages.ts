import type { SupabaseClient } from "@supabase/supabase-js";

import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { formatTicketWhen } from "@/lib/events/format";
import { ticketAccessUrl, ticketOrderUrl } from "@/lib/events/tokens";
import {
  sendWhatsAppMessage,
  type SendWhatsAppMessageParams,
  type SendWhatsAppMessageResult,
} from "@/lib/channels/send/twilio-whatsapp";
import type { TemplateKey } from "@/lib/channels/templates/registry";
import { createAdminClient } from "@/lib/supabase/admin";

export type TicketSend = (
  params: SendWhatsAppMessageParams,
) => Promise<SendWhatsAppMessageResult>;

export type TicketMessageResult = {
  sent: boolean;
  reason: string;
};

function buyerLang(value: string | null | undefined): "en" | "fr" {
  return value === "fr" ? "fr" : "en";
}

function venueText(venue: string | null | undefined, lang: "en" | "fr"): string {
  const trimmed = venue?.trim();
  if (trimmed) return trimmed;
  return lang === "fr"
    ? "le lieu indiqué sur la page de l'événement"
    : "the venue shown on the event page";
}

async function sendOne(params: {
  send: TicketSend;
  supabase: SupabaseClient;
  businessId: string;
  phone: string;
  text: string;
  templateKey: TemplateKey;
  variables: Record<string, string>;
  language: "en" | "fr";
}): Promise<TicketMessageResult> {
  try {
    await params.send({
      businessId: params.businessId,
      toPhoneE164: params.phone,
      text: params.text,
      audience: "buyer",
      template: { key: params.templateKey, variables: params.variables },
      templateLanguage: params.language,
      supabase: params.supabase,
    });
    return { sent: true, reason: "sent" };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (/template|service window/i.test(message)) {
      console.warn(
        `[ticket-messages] template not approved, message not sent key=${params.templateKey}`,
      );
      return { sent: false, reason: "template_not_approved" };
    }
    console.error("[ticket-messages] send failed", {
      key: params.templateKey,
      error: message,
    });
    return { sent: false, reason: "send_failed" };
  }
}

async function shopBits(supabase: SupabaseClient, businessId: string) {
  const { data } = await supabase
    .from("businesses")
    .select("id, name, slug")
    .eq("id", businessId)
    .maybeSingle();
  return data;
}

export async function sendTicketConfirmation(
  ticketOrderId: string,
  options?: { supabase?: SupabaseClient; send?: TicketSend },
): Promise<TicketMessageResult> {
  const supabase = options?.supabase ?? createAdminClient();
  const send = options?.send ?? sendWhatsAppMessage;
  const { data: order } = await supabase
    .from("ticket_orders")
    .select(
      "id, business_id, event_id, ref, buyer_phone_e164, buyer_lang, status",
    )
    .eq("id", ticketOrderId)
    .maybeSingle();
  if (!order || (order.status !== "paid" && order.status !== "free")) {
    return { sent: false, reason: "not_confirmed" };
  }
  const shop = await shopBits(supabase, order.business_id as string);
  if (!shop?.slug || !order.buyer_phone_e164) {
    return { sent: false, reason: "missing_shop" };
  }
  const { data: event } = await supabase
    .from("events")
    .select("title, starts_at, venue")
    .eq("id", order.event_id)
    .maybeSingle();
  if (!event) return { sent: false, reason: "missing_event" };

  const lang = buyerLang(order.buyer_lang as string | null);
  const when = formatTicketWhen(event.starts_at as string, lang);
  const venue = venueText(event.venue as string | null, lang);
  const link = ticketOrderUrl(shop.slug as string, order.ref as string);
  const copy = ticketBuyerCopy(lang);
  const text =
    lang === "fr"
      ? `Bonjour, vos billets pour ${event.title} sont confirmés. ${copy.yourTickets} : ${link}`
      : `Hello, your tickets for ${event.title} are confirmed. View them here: ${link}`;

  return sendOne({
    send,
    supabase,
    businessId: order.business_id as string,
    phone: order.buyer_phone_e164 as string,
    text,
    templateKey: "ticket_confirmed",
    variables: {
      eventTitle: String(event.title),
      whenText: when,
      venueText: venue,
      link,
    },
    language: lang,
  });
}

export async function sendTicketTransferred(params: {
  ticketId: string;
  fromName: string;
  supabase?: SupabaseClient;
  send?: TicketSend;
}): Promise<TicketMessageResult> {
  const supabase = params.supabase ?? createAdminClient();
  const send = params.send ?? sendWhatsAppMessage;
  const { data: ticket } = await supabase
    .from("tickets")
    .select(
      "id, ref, holder_name, holder_phone_e164, holder_lang, access_token_version, event_id, business_id, status",
    )
    .eq("id", params.ticketId)
    .maybeSingle();
  if (!ticket || ticket.status !== "valid" || !ticket.holder_phone_e164) {
    return { sent: false, reason: "not_valid" };
  }
  const shop = await shopBits(supabase, ticket.business_id as string);
  const { data: event } = await supabase
    .from("events")
    .select("title, starts_at")
    .eq("id", ticket.event_id)
    .maybeSingle();
  if (!shop?.slug || !event) return { sent: false, reason: "missing_shop" };

  const lang = buyerLang(ticket.holder_lang as string | null);
  const when = formatTicketWhen(event.starts_at as string, lang);
  const link = ticketAccessUrl(
    shop.slug as string,
    ticket.ref as string,
    Number(ticket.access_token_version),
  );
  const text =
    lang === "fr"
      ? `Bonjour, ${params.fromName} vous a transféré un billet pour ${event.title}. ${link}`
      : `Hello, ${params.fromName} has transferred a ticket for ${event.title} to you. ${link}`;

  return sendOne({
    send,
    supabase,
    businessId: ticket.business_id as string,
    phone: ticket.holder_phone_e164 as string,
    text,
    templateKey: "ticket_transferred",
    variables: {
      fromName: params.fromName,
      eventTitle: String(event.title),
      whenText: when,
      link,
    },
    language: lang,
  });
}

export async function sendEventCancelled(params: {
  ticketOrderId: string;
  supabase?: SupabaseClient;
  send?: TicketSend;
}): Promise<TicketMessageResult> {
  const supabase = params.supabase ?? createAdminClient();
  const send = params.send ?? sendWhatsAppMessage;
  const { data: order } = await supabase
    .from("ticket_orders")
    .select(
      "id, business_id, event_id, buyer_phone_e164, buyer_lang, status, total_pence",
    )
    .eq("id", params.ticketOrderId)
    .maybeSingle();
  if (!order?.buyer_phone_e164) return { sent: false, reason: "missing_order" };
  const shop = await shopBits(supabase, order.business_id as string);
  const { data: event } = await supabase
    .from("events")
    .select("title, starts_at")
    .eq("id", order.event_id)
    .maybeSingle();
  if (!shop || !event) return { sent: false, reason: "missing_shop" };

  const lang = buyerLang(order.buyer_lang as string | null);
  const when = formatTicketWhen(event.starts_at as string, lang);
  const free = Number(order.total_pence) <= 0 || order.status === "cancelled";
  const refundText =
    lang === "fr"
      ? free
        ? "votre commande était gratuite, aucun remboursement n'est dû."
        : "vos billets sont remboursés en totalité."
      : free
        ? "your order was free, so no refund is due."
        : "your tickets are being refunded in full.";
  const text =
    lang === "fr"
      ? `Bonjour, ${shop.name} a dû annuler ${event.title}. ${refundText}`
      : `Hello, ${shop.name} has had to cancel ${event.title}. ${refundText}`;

  return sendOne({
    send,
    supabase,
    businessId: order.business_id as string,
    phone: order.buyer_phone_e164 as string,
    text,
    templateKey: "event_cancelled",
    variables: {
      shopName: String(shop.name),
      eventTitle: String(event.title),
      whenText: when,
      refundText,
    },
    language: lang,
  });
}

export async function sendTicketLateRefund(params: {
  ticketOrderId: string;
  supabase?: SupabaseClient;
  send?: TicketSend;
}): Promise<TicketMessageResult> {
  const supabase = params.supabase ?? createAdminClient();
  const send = params.send ?? sendWhatsAppMessage;
  const { data: order } = await supabase
    .from("ticket_orders")
    .select("business_id, buyer_phone_e164, buyer_lang, ref")
    .eq("id", params.ticketOrderId)
    .maybeSingle();
  if (!order?.buyer_phone_e164) return { sent: false, reason: "missing_order" };
  const lang = buyerLang(order.buyer_lang as string | null);
  const text =
    lang === "fr"
      ? `Le paiement de la commande ${order.ref} est arrivé trop tard. Les billets n'étaient plus disponibles, donc le montant a été remboursé en totalité.`
      : `Payment for order ${order.ref} arrived too late. The tickets were no longer available, so the full amount has been refunded.`;
  try {
    await send({
      businessId: order.business_id as string,
      toPhoneE164: order.buyer_phone_e164 as string,
      text,
      audience: "buyer",
      supabase,
    });
    return { sent: true, reason: "sent" };
  } catch (caught) {
    console.error("[ticket-messages] late refund notice failed", {
      error: caught instanceof Error ? caught.message : String(caught),
    });
    return { sent: false, reason: "send_failed" };
  }
}
