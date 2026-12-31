import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { reserveTicketsAdmin } from "@/lib/events/buyer-reads";
import { createTicketCheckoutSession } from "@/lib/events/checkout";
import { sendTicketConfirmation } from "@/lib/events/messages";
import { loadPublicTicketShop } from "@/lib/events/public-events";
import { ticketOrderPath } from "@/lib/events/tokens";
import { findOrCreateCustomer } from "@/lib/channels/normaliser";
import { resolveLang } from "@/lib/i18n";
import {
  applicationFeeForCheckout,
  getActivePricing,
} from "@/lib/pricing/config";
import { parseBuyerPhone } from "@/lib/storefront/phone";
import { createAdminClient } from "@/lib/supabase/admin";

const NAME_MAX = 80;
const HOLD_MINUTES = 30;
/** Stripe cannot expire a Checkout session sooner than 30 minutes. */
const HOLD_BUFFER_MS = 45_000;

export type TicketPurchaseInput = {
  slug: string;
  eventId: string;
  items: { ticketTypeId: string; quantity: number }[];
  name: string;
  phone: string;
  email?: string | null;
  lang?: string | null;
};

export type TicketPurchaseResult =
  | {
      ok: true;
      checkoutUrl: string | null;
      confirmed: boolean;
      orderRef: string;
      managePath: string;
      totalPence: number;
    }
  | { ok: false; status: number; error: string };

function rpcToken(message: string): string {
  const match = message.match(
    /sold_out|too_many|event_closed|invalid_buyer/,
  );
  return match?.[0] ?? "";
}

async function releaseHold(orderId: string): Promise<void> {
  const admin = createAdminClient();
  await admin
    .from("ticket_orders")
    .update({ status: "expired", hold_expires_at: null })
    .eq("id", orderId)
    .eq("status", "held");
  await admin
    .from("tickets")
    .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
    .eq("ticket_order_id", orderId)
    .eq("status", "held");
}

export async function purchaseTickets(
  input: TicketPurchaseInput,
): Promise<TicketPurchaseResult> {
  const lang = resolveLang(input.lang);
  const copy = ticketBuyerCopy(lang);
  const shop = await loadPublicTicketShop(input.slug);
  if (!shop || !shop.enabled) {
    return { ok: false, status: 404, error: copy.eventClosed };
  }
  if (!shop.available) {
    return { ok: false, status: 409, error: copy.checkoutUnavailable };
  }

  const name = input.name.trim();
  if (!name || name.length > NAME_MAX) {
    return { ok: false, status: 400, error: copy.invalidBuyer };
  }
  const phone = parseBuyerPhone(input.phone);
  if (!phone.ok) {
    return { ok: false, status: 400, error: copy.invalidBuyer };
  }
  const email = input.email?.trim() || null;
  const items = input.items
    .map((item) => ({
      ticket_type_id: item.ticketTypeId,
      quantity: Math.trunc(Number(item.quantity) || 0),
    }))
    .filter((item) => item.ticket_type_id && item.quantity > 0);
  if (items.length < 1) {
    return { ok: false, status: 400, error: copy.tooMany };
  }

  const admin = createAdminClient();
  const reserved = await reserveTicketsAdmin(admin, {
    eventId: input.eventId,
    items,
    buyerName: name,
    buyerPhone: phone.e164,
    buyerLang: lang,
    buyerEmail: email,
    holdMinutes: HOLD_MINUTES,
  });
  if (reserved.error) {
    const token = rpcToken(reserved.error.message);
    if (token === "sold_out") return { ok: false, status: 409, error: copy.soldOutError };
    if (token === "too_many") return { ok: false, status: 409, error: copy.tooMany };
    if (token === "event_closed") {
      return { ok: false, status: 409, error: copy.eventClosed };
    }
    if (token === "invalid_buyer") {
      return { ok: false, status: 400, error: copy.invalidBuyer };
    }
    console.error("[tickets] reserve failed", reserved.error.message);
    return { ok: false, status: 500, error: copy.loadError };
  }

  const row = Array.isArray(reserved.data) ? reserved.data[0] : reserved.data;
  const orderId = row?.ticket_order_id as string | undefined;
  const orderRef = row?.order_ref as string | undefined;
  if (!orderId || !orderRef) {
    return { ok: false, status: 500, error: copy.loadError };
  }

  await findOrCreateCustomer(admin, {
    businessId: shop.businessId,
    phoneE164: phone.e164,
    name,
  });

  const { data: order } = await admin
    .from("ticket_orders")
    .select("id, total_pence, hold_expires_at")
    .eq("id", orderId)
    .maybeSingle();
  const totalPence = Math.max(0, Number(order?.total_pence ?? 0));
  const managePath = ticketOrderPath(shop.slug, orderRef);

  if (totalPence <= 0) {
    await admin
      .from("ticket_orders")
      .update({
        status: "free",
        hold_expires_at: null,
        paid_at: new Date().toISOString(),
        platform_fee_pence: 0,
      })
      .eq("id", orderId)
      .eq("status", "held");
    await admin
      .from("tickets")
      .update({ status: "valid" })
      .eq("ticket_order_id", orderId)
      .eq("status", "held");
    try {
      await sendTicketConfirmation(orderId);
    } catch (caught) {
      console.error("[tickets] free confirmation failed", {
        orderId,
        error: caught instanceof Error ? caught.message : String(caught),
      });
    }
    return {
      ok: true,
      checkoutUrl: null,
      confirmed: true,
      orderRef,
      managePath,
      totalPence: 0,
    };
  }

  if (!shop.connectedAccountId) {
    await releaseHold(orderId);
    return { ok: false, status: 409, error: copy.checkoutUnavailable };
  }

  const pricing = await getActivePricing();
  const feePence = applicationFeeForCheckout({
    amountPence: totalPence,
    pricing,
    subscriptionStatus: shop.subscriptionStatus,
  });
  const sellerTransferPence = Math.max(0, totalPence - feePence);
  await admin
    .from("ticket_orders")
    .update({ platform_fee_pence: feePence })
    .eq("id", orderId);

  const holdMs = Date.parse(String(order?.hold_expires_at ?? ""));
  const minExpiry = Date.now() + HOLD_MINUTES * 60_000 + HOLD_BUFFER_MS;
  const expiresAtUnix = Math.floor(
    Math.max(Number.isFinite(holdMs) ? holdMs : 0, minExpiry) / 1000,
  );

  const { data: event } = await admin
    .from("events")
    .select("title")
    .eq("id", input.eventId)
    .maybeSingle();

  try {
    const session = await createTicketCheckoutSession({
      connectedAccountId: shop.connectedAccountId,
      ticketOrderId: orderId,
      orderRef,
      slug: shop.slug,
      eventTitle: (event?.title as string) || "Tickets",
      amountPence: totalPence,
      sellerTransferPence,
      expiresAtUnix,
      lang,
    });
    await admin
      .from("ticket_orders")
      .update({ stripe_checkout_session_id: session.id })
      .eq("id", orderId);
    if (!session.url) {
      await releaseHold(orderId);
      return { ok: false, status: 500, error: copy.loadError };
    }
    return {
      ok: true,
      checkoutUrl: session.url,
      confirmed: false,
      orderRef,
      managePath,
      totalPence,
    };
  } catch (caught) {
    console.error("[tickets] checkout session failed", {
      orderId,
      error: caught instanceof Error ? caught.message : String(caught),
    });
    await releaseHold(orderId);
    return { ok: false, status: 500, error: copy.loadError };
  }
}
