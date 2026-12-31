import type { SupabaseClient } from "@supabase/supabase-js";

import { refundLine } from "@/lib/bookings/cancellation";
import { bookingManageUrl } from "@/lib/bookings/manage-token";
import { formatShopDateTime } from "@/lib/bookings/seller-time";
import {
  sendWhatsAppMessage,
  type SendWhatsAppMessageParams,
  type SendWhatsAppMessageResult,
} from "@/lib/channels/send/twilio-whatsapp";
import { isInServiceWindow } from "@/lib/channels/service-window";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  isTemplatesEnabled,
  lookupApprovedTemplate,
} from "@/lib/channels/templates/lookup";
import type { TemplateKey } from "@/lib/channels/templates/registry";
import { formatPence } from "@/lib/orders/display";
import { createAdminClient } from "@/lib/supabase/admin";

export type BookingSend = (
  params: SendWhatsAppMessageParams,
) => Promise<SendWhatsAppMessageResult>;

export type BookingMessageResult = {
  sent: boolean;
  reason: string;
};

type BookingMessageRow = {
  id: string;
  business_id: string;
  customer_id: string | null;
  buyer_name: string | null;
  buyer_phone_e164: string | null;
  starts_at: string;
  status: string;
  paid_pence: number;
  refunded_pence: number;
  booking_ref: string;
  buyer_lang: string | null;
  confirmation_sent_at: string | null;
  reminder_sent_at: string | null;
  service_id: string;
};

async function loadMessageBooking(
  supabase: SupabaseClient,
  bookingId: string,
): Promise<BookingMessageRow | null> {
  const { data } = await supabase
    .from("bookings")
    .select(
      "id, business_id, customer_id, buyer_name, buyer_phone_e164, starts_at, status, paid_pence, refunded_pence, booking_ref, buyer_lang, confirmation_sent_at, reminder_sent_at, service_id",
    )
    .eq("id", bookingId)
    .maybeSingle();
  return (data as BookingMessageRow | null) ?? null;
}

async function shopBits(supabase: SupabaseClient, businessId: string) {
  const { data } = await supabase
    .from("businesses")
    .select("id, name, slug, timezone, seller_whatsapp_phone_e164, whatsapp_phone_e164")
    .eq("id", businessId)
    .maybeSingle();
  return data;
}

async function serviceName(
  supabase: SupabaseClient,
  businessId: string,
  serviceId: string,
): Promise<string> {
  const { data } = await supabase
    .from("services")
    .select("name")
    .eq("id", serviceId)
    .eq("business_id", businessId)
    .maybeSingle();
  return (data?.name as string | undefined) ?? "Booking";
}

function buyerLang(value: string | null | undefined): "en" | "fr" {
  return value === "fr" ? "fr" : "en";
}

async function sellerLang(
  supabase: SupabaseClient,
  businessId: string,
): Promise<"en" | "fr"> {
  const raw = await getBusinessSellerLanguage(supabase, businessId);
  return raw?.toLowerCase().startsWith("fr") ? "fr" : "en";
}

async function canSendNow(params: {
  supabase: SupabaseClient;
  businessId: string;
  phone: string;
  templateKey: TemplateKey;
  language: "en" | "fr";
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isTemplatesEnabled()) return { ok: true };
  const { data: customer } = await params.supabase
    .from("customers")
    .select("last_customer_message_at")
    .eq("business_id", params.businessId)
    .eq("phone_e164", params.phone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null | undefined) ?? null,
  });
  if (inWindow) return { ok: true };
  const approved = await lookupApprovedTemplate({
    supabase: params.supabase,
    key: params.templateKey,
    language: params.language,
    businessId: params.businessId,
  });
  if (approved) return { ok: true };
  console.warn(
    `[booking-messages] template not approved, message not sent key=${params.templateKey}`,
  );
  return { ok: false, reason: "template_not_approved" };
}

async function sendOne(params: {
  send: BookingSend;
  supabase: SupabaseClient;
  businessId: string;
  phone: string;
  text: string;
  templateKey: TemplateKey;
  variables: Record<string, string>;
  language: "en" | "fr";
  audience: "buyer" | "seller";
  customerId?: string | null;
}): Promise<BookingMessageResult> {
  const allowed = await canSendNow({
    supabase: params.supabase,
    businessId: params.businessId,
    phone: params.phone,
    templateKey: params.templateKey,
    language: params.language,
  });
  if (!allowed.ok) return { sent: false, reason: allowed.reason };
  try {
    await params.send({
      businessId: params.businessId,
      toPhoneE164: params.phone,
      text: params.text,
      customerId: params.customerId,
      audience: params.audience,
      template: { key: params.templateKey, variables: params.variables },
      templateLanguage: params.language,
      supabase: params.supabase,
    });
    return { sent: true, reason: "sent" };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (/template|service window/i.test(message)) {
      console.warn(
        `[booking-messages] template not approved, message not sent key=${params.templateKey}`,
      );
      return { sent: false, reason: "template_not_approved" };
    }
    console.error("[booking-messages] send failed", {
      key: params.templateKey,
      error: message,
    });
    return { sent: false, reason: "send_failed" };
  }
}

export async function sendBookingConfirmation(
  bookingId: string,
  options?: { supabase?: SupabaseClient; send?: BookingSend },
): Promise<BookingMessageResult> {
  const supabase = options?.supabase ?? createAdminClient();
  const send = options?.send ?? sendWhatsAppMessage;
  const booking = await loadMessageBooking(supabase, bookingId);
  if (!booking || booking.status !== "confirmed") {
    return { sent: false, reason: "not_confirmed" };
  }
  if (booking.confirmation_sent_at) {
    return { sent: false, reason: "already_sent" };
  }

  const { data: claimed } = await supabase
    .from("bookings")
    .update({ confirmation_sent_at: new Date().toISOString() })
    .eq("id", bookingId)
    .is("confirmation_sent_at", null)
    .select("id")
    .maybeSingle();
  if (!claimed) return { sent: false, reason: "already_sent" };

  const shop = await shopBits(supabase, booking.business_id);
  if (!shop?.slug) {
    await supabase
      .from("bookings")
      .update({ confirmation_sent_at: null })
      .eq("id", bookingId);
    return { sent: false, reason: "missing_shop" };
  }

  const lang = buyerLang(booking.buyer_lang);
  const service = await serviceName(supabase, booking.business_id, booking.service_id);
  const when = formatShopDateTime(booking.starts_at, shop.timezone || "Europe/London", lang);
  const link = bookingManageUrl(shop.slug as string, booking.booking_ref);
  const buyerText =
    lang === "fr"
      ? `Votre réservation ${service} le ${when} chez ${shop.name} est confirmée. Gérez-la ici : ${link}`
      : `Your ${service} booking on ${when} at ${shop.name} is confirmed. Manage it here: ${link}`;

  let buyer: BookingMessageResult = { sent: false, reason: "no_phone" };
  if (booking.buyer_phone_e164) {
    buyer = await sendOne({
      send,
      supabase,
      businessId: booking.business_id,
      phone: booking.buyer_phone_e164,
      text: buyerText,
      templateKey: "booking_confirmed",
      variables: {
        service,
        dateTime: when,
        shopName: String(shop.name),
        manageLink: link,
      },
      language: lang,
      audience: "buyer",
      customerId: booking.customer_id,
    });
  }

  const sellerPhone = (shop.seller_whatsapp_phone_e164 as string | null)?.trim();
  if (sellerPhone) {
    const sLang = await sellerLang(supabase, booking.business_id);
    const paidLine =
      booking.paid_pence > 0
        ? sLang === "fr"
          ? `Payé ${formatPence(booking.paid_pence)}`
          : `Paid ${formatPence(booking.paid_pence)}`
        : sLang === "fr"
          ? "Non payé en ligne"
          : "Not paid online";
    const sellerText =
      sLang === "fr"
        ? `Nouvelle réservation : ${service} le ${when} pour ${booking.buyer_name ?? "client"}. ${paidLine}.`
        : `New booking: ${service} on ${when} for ${booking.buyer_name ?? "customer"}. ${paidLine}.`;
    await sendOne({
      send,
      supabase,
      businessId: booking.business_id,
      phone: sellerPhone,
      text: sellerText,
      templateKey: "seller_new_booking",
      variables: {
        service,
        dateTime: when,
        buyerName: booking.buyer_name ?? "Customer",
        paidLine,
      },
      language: sLang,
      audience: "seller",
    });
  }

  if (!buyer.sent && buyer.reason === "template_not_approved") {
    await supabase
      .from("bookings")
      .update({ confirmation_sent_at: null })
      .eq("id", bookingId);
  }
  return buyer.sent ? { sent: true, reason: "sent" } : buyer;
}

export async function sendBookingReminder(
  bookingId: string,
  options?: { supabase?: SupabaseClient; send?: BookingSend },
): Promise<BookingMessageResult> {
  const supabase = options?.supabase ?? createAdminClient();
  const send = options?.send ?? sendWhatsAppMessage;
  const booking = await loadMessageBooking(supabase, bookingId);
  if (!booking || booking.status !== "confirmed") {
    return { sent: false, reason: "not_confirmed" };
  }
  if (booking.reminder_sent_at) return { sent: false, reason: "already_sent" };

  const { data: claimed } = await supabase
    .from("bookings")
    .update({ reminder_sent_at: new Date().toISOString() })
    .eq("id", bookingId)
    .is("reminder_sent_at", null)
    .select("id")
    .maybeSingle();
  if (!claimed) return { sent: false, reason: "already_sent" };

  const shop = await shopBits(supabase, booking.business_id);
  if (!shop?.slug || !booking.buyer_phone_e164) {
    await supabase.from("bookings").update({ reminder_sent_at: null }).eq("id", bookingId);
    return { sent: false, reason: "missing_phone" };
  }
  const lang = buyerLang(booking.buyer_lang);
  const service = await serviceName(supabase, booking.business_id, booking.service_id);
  const when = formatShopDateTime(booking.starts_at, shop.timezone || "Europe/London", lang);
  const link = bookingManageUrl(shop.slug as string, booking.booking_ref);
  const text =
    lang === "fr"
      ? `Rappel : ${service} le ${when} chez ${shop.name}. Gérez la réservation ici : ${link}`
      : `Reminder: ${service} on ${when} at ${shop.name}. Manage the booking here: ${link}`;
  const result = await sendOne({
    send,
    supabase,
    businessId: booking.business_id,
    phone: booking.buyer_phone_e164,
    text,
    templateKey: "booking_reminder",
    variables: {
      service,
      dateTime: when,
      shopName: String(shop.name),
      manageLink: link,
    },
    language: lang,
    audience: "buyer",
    customerId: booking.customer_id,
  });
  if (!result.sent) {
    await supabase.from("bookings").update({ reminder_sent_at: null }).eq("id", bookingId);
  }
  return result;
}

export async function sendBookingCancelledMessages(
  bookingId: string,
  options?: {
    supabase?: SupabaseClient;
    send?: BookingSend;
    cancelledBy: "buyer" | "seller" | "system";
    refundPence: number;
  },
): Promise<void> {
  const supabase = options?.supabase ?? createAdminClient();
  const send = options?.send ?? sendWhatsAppMessage;
  const booking = await loadMessageBooking(supabase, bookingId);
  if (!booking) return;
  const shop = await shopBits(supabase, booking.business_id);
  if (!shop) return;
  const lang = buyerLang(booking.buyer_lang);
  const service = await serviceName(supabase, booking.business_id, booking.service_id);
  const when = formatShopDateTime(booking.starts_at, shop.timezone || "Europe/London", lang);
  const line = refundLine(options?.refundPence ?? booking.refunded_pence, lang);
  const buyerText =
    lang === "fr"
      ? `Votre réservation ${service} le ${when} est annulée. ${line}.`
      : `Your ${service} booking on ${when} is cancelled. ${line}.`;

  if (booking.buyer_phone_e164) {
    await sendOne({
      send,
      supabase,
      businessId: booking.business_id,
      phone: booking.buyer_phone_e164,
      text: buyerText,
      templateKey: "booking_cancelled",
      variables: { service, dateTime: when, refundLine: line },
      language: lang,
      audience: "buyer",
      customerId: booking.customer_id,
    });
  }

  if (options?.cancelledBy === "buyer") {
    const sellerPhone = (shop.seller_whatsapp_phone_e164 as string | null)?.trim();
    if (!sellerPhone) return;
    const sLang = await sellerLang(supabase, booking.business_id);
    const sLine = refundLine(options.refundPence, sLang);
    const sellerText =
      sLang === "fr"
        ? `Le client a annulé ${service} le ${when} (${booking.buyer_name ?? "client"}). ${sLine}.`
        : `The customer cancelled ${service} on ${when} (${booking.buyer_name ?? "customer"}). ${sLine}.`;
    await sendOne({
      send,
      supabase,
      businessId: booking.business_id,
      phone: sellerPhone,
      text: sellerText,
      templateKey: "seller_booking_cancelled",
      variables: {
        service,
        dateTime: when,
        buyerName: booking.buyer_name ?? "Customer",
        refundLine: sLine,
      },
      language: sLang,
      audience: "seller",
    });
  }
}
