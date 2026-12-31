import type { SupabaseClient } from "@supabase/supabase-js";

import { generateBookingRef } from "@/lib/bookings/booking-ref";
import { sendBookingConfirmation } from "@/lib/bookings/messages";
import { createBookingCheckoutSession } from "@/lib/bookings/checkout";
import { ensureDefaultProvider } from "@/lib/bookings/default-provider";
import { expireStaleHolds } from "@/lib/bookings/holds";
import {
  availableSlots,
  isSlotStillFree,
  loadAvailabilityInput,
} from "@/lib/bookings/load-availability";
import { amountDueNowPence } from "@/lib/bookings/payment-due";
import {
  loadPublicBookingShop,
  loadQuoteBookingShop,
} from "@/lib/bookings/public-shop";
import { shopYmd } from "@/lib/bookings/seller-time";
import type { BookingPaymentOverride, DaySlots, DepositType, PaymentMode } from "@/lib/bookings/types";
import { findOrCreateCustomer } from "@/lib/channels/normaliser";
import { recordMarketingOptIn } from "@/lib/customers/consent";
import { touchCustomerLastActivity } from "@/lib/customers/last-activity";
import {
  applicationFeeForCheckout,
  getActivePricing,
} from "@/lib/pricing/config";
import { quoteAmountDueNowPence, type QuoteDepositType } from "@/lib/quotes/amount-due";
import { requireQuoteAccess } from "@/lib/quotes/access";
import { markQuoteBookedFromBooking } from "@/lib/quotes/booking-hooks";
import { quoteAccessPath } from "@/lib/quotes/quote-token";
import { publicAppOrigin } from "@/lib/storefront/url";
import { parseBuyerPhone } from "@/lib/storefront/phone";
import { getOpenCheckoutUrl } from "@/lib/stripe/checkout";
import { createAdminClient } from "@/lib/supabase/admin";

const MINUTE_MS = 60_000;
/** Hold and Checkout session share this clock. Stripe cannot expire sooner than 30 minutes. */
export const BOOKING_HOLD_MS = 30 * MINUTE_MS;
/** Extra seconds so session creation cannot fall under Stripe's 30-minute floor. */
const HOLD_BUFFER_MS = 45_000;
const PENDING_HOLD_CAP = 3;
const NOTE_MAX = 300;
const NAME_MAX = 80;

export type CreateBuyerBookingInput = {
  slug: string;
  serviceId: string;
  startsAt: string;
  name: string;
  phone: string;
  note?: string | null;
  lang?: string | null;
  now?: Date;
  quoteRef?: string | null;
  quoteToken?: string | null;
  marketingOptIn?: boolean;
};

export type CreateBuyerBookingResult =
  | {
      ok: true;
      checkoutUrl: string | null;
      confirmed: boolean;
      bookingRef: string;
      dueNowPence: number;
      balancePence: number;
    }
  | {
      ok: false;
      status: number;
      error: string;
      slots?: DaySlots[];
    };

export type PreviewAmountResult =
  | { ok: true; pricePence: number; dueNowPence: number; balancePence: number }
  | { ok: false; status: number; error: string };

function holdExpiry(now: Date): Date {
  return new Date(now.getTime() + BOOKING_HOLD_MS + HOLD_BUFFER_MS);
}

async function lookupOverride(
  admin: SupabaseClient,
  businessId: string,
  phoneE164: string,
): Promise<BookingPaymentOverride | null> {
  const { data } = await admin
    .from("customers")
    .select("booking_payment_override")
    .eq("business_id", businessId)
    .eq("phone_e164", phoneE164)
    .is("deleted_at", null)
    .maybeSingle();
  const value = data?.booking_payment_override;
  return value === "full" || value === "deposit" ? value : null;
}

async function resolveQuoteBooking(input: {
  slug: string;
  quoteRef?: string | null;
  quoteToken?: string | null;
  serviceId?: string | null;
}): Promise<
  | {
      ok: true;
      quoteId: string;
      serviceId: string;
      totalPence: number;
      depositType: QuoteDepositType;
      depositValue: number;
      buyerLang: "en" | "fr";
    }
  | { ok: false; status: number; error: string }
  | null
> {
  const quoteRef = input.quoteRef?.trim() ?? "";
  const quoteToken = input.quoteToken?.trim() ?? "";
  if (!quoteRef && !quoteToken) return null;
  const access = await requireQuoteAccess({
    slug: input.slug,
    quoteRef,
    token: quoteToken,
  });
  if (!access.ok) return access;
  if (access.quote.status !== "sent") {
    return { ok: false, status: 409, error: "This quote cannot be booked." };
  }
  if (!access.quote.service_id) {
    return { ok: false, status: 409, error: "Accept the quote before choosing a time." };
  }
  if (input.serviceId && input.serviceId !== access.quote.service_id) {
    return { ok: false, status: 403, error: "This quote cannot book that service." };
  }
  return {
    ok: true,
    quoteId: access.quote.id,
    serviceId: access.quote.service_id,
    totalPence: Number(access.quote.total_pence),
    depositType: access.quote.deposit_type as QuoteDepositType,
    depositValue: Number(access.quote.deposit_value),
    buyerLang: access.quote.buyer_lang === "fr" ? "fr" : "en",
  };
}

export async function previewBookingAmount(input: {
  slug: string;
  serviceId: string;
  phone: string;
  quoteRef?: string | null;
  quoteToken?: string | null;
}): Promise<PreviewAmountResult> {
  const quote = await resolveQuoteBooking(input);
  if (quote && !quote.ok) return quote;
  const shop = quote
    ? await loadQuoteBookingShop(input.slug)
    : await loadPublicBookingShop(input.slug);
  if (!shop) return { ok: false, status: 404, error: "Shop not found." };
  if (!shop.available) {
    return { ok: false, status: 409, error: "Booking is not available right now." };
  }
  const parsed = parseBuyerPhone(input.phone);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };

  const admin = createAdminClient();
  const serviceId = quote?.ok ? quote.serviceId : input.serviceId;
  const { data: service } = await admin
    .from("services")
    .select("id, price_pence, payment_mode, deposit_type, deposit_value, active, deleted_at, quote_id")
    .eq("id", serviceId)
    .eq("business_id", shop.businessId)
    .maybeSingle();
  if (!service || service.deleted_at || service.active === false) {
    return { ok: false, status: 400, error: "Choose a service that is still available." };
  }
  if (!quote && service.quote_id) {
    return { ok: false, status: 400, error: "Choose a service that is still available." };
  }

  const pricePence = quote?.ok ? quote.totalPence : Number(service.price_pence);
  const dueNowPence = quote?.ok
    ? quoteAmountDueNowPence({
        totalPence: quote.totalPence,
        depositType: quote.depositType,
        depositValue: quote.depositValue,
      })
    : amountDueNowPence({
        pricePence,
        paymentMode: service.payment_mode as PaymentMode,
        depositType: service.deposit_type as DepositType,
        depositValue: Number(service.deposit_value),
        customerOverride: await lookupOverride(admin, shop.businessId, parsed.e164),
      });
  return {
    ok: true,
    pricePence,
    dueNowPence,
    balancePence: Math.max(0, pricePence - dueNowPence),
  };
}

async function freshSlots(
  admin: SupabaseClient,
  shop: { businessId: string; timezone: string; maxAdvanceDays: number },
  providerId: string,
  durationMinutes: number,
  bufferMinutes: number,
  date: string,
  now: Date,
): Promise<DaySlots[]> {
  const loaded = await loadAvailabilityInput(admin, {
    businessId: shop.businessId,
    providerId,
    durationMinutes,
    bufferMinutes,
    fromDate: date,
    toDate: date,
    now,
  });
  if ("error" in loaded) return [];
  return availableSlots(loaded);
}

/**
 * Create a public booking. The browser never supplies prices.
 * Money is integer pence. Deposit rounding is round-half-up (amountDueNowPence).
 * Platform fee is round-half-up (applicationFeeForCheckout). Seller transfer = amount − fee.
 */
export async function createBuyerBooking(
  input: CreateBuyerBookingInput,
): Promise<CreateBuyerBookingResult> {
  const now = input.now ?? new Date();
  const quote = await resolveQuoteBooking({
    slug: input.slug,
    quoteRef: input.quoteRef,
    quoteToken: input.quoteToken,
    serviceId: input.serviceId,
  });
  if (quote && !quote.ok) return quote;
  const shop = quote
    ? await loadQuoteBookingShop(input.slug)
    : await loadPublicBookingShop(input.slug);
  if (!shop) return { ok: false, status: 404, error: "Shop not found." };
  if (!shop.available) {
    return { ok: false, status: 409, error: "Booking is not available right now." };
  }

  const name = input.name.trim();
  if (!name) return { ok: false, status: 400, error: "Enter your name." };
  if (name.length > NAME_MAX) {
    return { ok: false, status: 400, error: "Name is too long." };
  }
  const parsed = parseBuyerPhone(input.phone);
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
  const note = (input.note ?? "").trim();
  if (note.length > NOTE_MAX) {
    return { ok: false, status: 400, error: "Keep the note to 300 characters." };
  }

  const start = new Date(input.startsAt);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, status: 400, error: "Choose a valid time." };
  }
  const startsAt = start.toISOString();

  const admin = createAdminClient();
  const serviceId = quote?.ok ? quote.serviceId : input.serviceId;
  const { data: service } = await admin
    .from("services")
    .select(
      "id, name, duration_minutes, buffer_minutes, price_pence, payment_mode, deposit_type, deposit_value, active, deleted_at, quote_id",
    )
    .eq("id", serviceId)
    .eq("business_id", shop.businessId)
    .maybeSingle();
  if (!service || service.deleted_at || service.active === false) {
    return { ok: false, status: 400, error: "Choose a service that is still available." };
  }
  if (!quote && service.quote_id) {
    return { ok: false, status: 400, error: "Choose a service that is still available." };
  }

  if (quote?.ok) {
    const { data: openQuoteBooking } = await admin
      .from("bookings")
      .select("id, booking_ref, stripe_checkout_session_id, status, deposit_pence_snapshot, price_pence_snapshot")
      .eq("quote_id", quote.quoteId)
      .in("status", ["pending_payment", "confirmed"])
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (openQuoteBooking?.status === "confirmed") {
      return { ok: false, status: 409, error: "This quote is already booked." };
    }
    if (openQuoteBooking?.stripe_checkout_session_id) {
      const url = await getOpenCheckoutUrl(openQuoteBooking.stripe_checkout_session_id as string);
      if (url) {
        const due = Number(openQuoteBooking.deposit_pence_snapshot);
        const price = Number(openQuoteBooking.price_pence_snapshot);
        return {
          ok: true,
          checkoutUrl: url,
          confirmed: false,
          bookingRef: openQuoteBooking.booking_ref as string,
          dueNowPence: due,
          balancePence: Math.max(0, price - due),
        };
      }
    }
  }

  const provider = await ensureDefaultProvider(admin, shop.businessId);
  if ("error" in provider) {
    return { ok: false, status: 500, error: "Could not open the diary. Please try again." };
  }

  await expireStaleHolds(admin, provider.id, now);

  const { data: existing } = await admin
    .from("bookings")
    .select("id, booking_ref, stripe_checkout_session_id, hold_expires_at, deposit_pence_snapshot, price_pence_snapshot, status")
    .eq("business_id", shop.businessId)
    .eq("provider_id", provider.id)
    .eq("buyer_phone_e164", parsed.e164)
    .eq("starts_at", startsAt)
    .eq("status", "pending_payment")
    .gt("hold_expires_at", now.toISOString())
    .maybeSingle();

  const duration = Number(service.duration_minutes);
  const buffer = Number(service.buffer_minutes ?? 0);
  const endsAt = new Date(start.getTime() + (duration + buffer) * MINUTE_MS).toISOString();
  const date = shopYmd(start, shop.timezone);

  if (existing?.stripe_checkout_session_id) {
    const url = await getOpenCheckoutUrl(existing.stripe_checkout_session_id as string);
    if (url) {
      const due = Number(existing.deposit_pence_snapshot);
      const price = Number(existing.price_pence_snapshot);
      return {
        ok: true,
        checkoutUrl: url,
        confirmed: false,
        bookingRef: existing.booking_ref as string,
        dueNowPence: due,
        balancePence: Math.max(0, price - due),
      };
    }
  }

  if (!existing) {
    const loaded = await loadAvailabilityInput(admin, {
      businessId: shop.businessId,
      providerId: provider.id,
      durationMinutes: duration,
      bufferMinutes: buffer,
      fromDate: date,
      toDate: date,
      now,
    });
    if ("error" in loaded) {
      return { ok: false, status: 500, error: "Could not check that time. Please try again." };
    }
    if (!isSlotStillFree({ ...loaded, start: startsAt })) {
      return {
        ok: false,
        status: 409,
        error: "That time was just taken, please pick another",
        slots: availableSlots(loaded),
      };
    }
  }

  const { count: pendingCount } = await admin
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .eq("business_id", shop.businessId)
    .eq("buyer_phone_e164", parsed.e164)
    .eq("status", "pending_payment")
    .gt("hold_expires_at", now.toISOString());
  if ((pendingCount ?? 0) >= PENDING_HOLD_CAP && !existing) {
    return {
      ok: false,
      status: 429,
      error: "You already have bookings waiting for payment. Finish or wait for those to expire.",
    };
  }

  const found = await findOrCreateCustomer(admin, {
    businessId: shop.businessId,
    phoneE164: parsed.e164,
    name,
    channel: "booking",
  });
  if (found.status !== "ok") {
    return { ok: false, status: 500, error: "Could not save your details. Please try again." };
  }
  if (input.marketingOptIn) {
    await recordMarketingOptIn(admin, found.customerId, "booking");
  }
  await touchCustomerLastActivity(admin, found.customerId);

  const override = quote?.ok
    ? null
    : await lookupOverride(admin, shop.businessId, parsed.e164);
  const pricePence = quote?.ok ? quote.totalPence : Number(service.price_pence);
  const paymentMode = (
    quote?.ok
      ? quote.depositType === "none"
        ? "full"
        : "deposit"
      : service.payment_mode
  ) as PaymentMode;
  // Integer pence. amountDueNowPence rounds deposits half-up.
  const dueNowPence = quote?.ok
    ? quoteAmountDueNowPence({
        totalPence: quote.totalPence,
        depositType: quote.depositType,
        depositValue: quote.depositValue,
      })
    : amountDueNowPence({
        pricePence,
        paymentMode,
        depositType: service.deposit_type as DepositType,
        depositValue: Number(service.deposit_value),
        customerOverride: override,
      });
  const balancePence = Math.max(0, pricePence - dueNowPence);
  const free = dueNowPence <= 0;
  const holdExpiresAt = free ? null : holdExpiry(now);

  let bookingId: string | null = existing?.id ? (existing.id as string) : null;
  let bookingRef = (existing?.booking_ref as string | undefined) ?? generateBookingRef();

  if (!bookingId) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const { data: created, error: insertError } = await admin
        .from("bookings")
        .insert({
          business_id: shop.businessId,
          provider_id: provider.id,
          service_id: service.id,
          customer_id: found.customerId,
          buyer_name: name,
          buyer_phone_e164: parsed.e164,
          starts_at: startsAt,
          ends_at: endsAt,
          status: free ? "confirmed" : "pending_payment",
          price_pence_snapshot: pricePence,
          payment_mode_snapshot: paymentMode,
          deposit_pence_snapshot: dueNowPence,
          paid_pence: 0,
          booking_ref: bookingRef,
          hold_expires_at: holdExpiresAt?.toISOString() ?? null,
          notes: note || null,
          buyer_lang: quote?.ok ? quote.buyerLang : input.lang === "fr" ? "fr" : "en",
          quote_id: quote?.ok ? quote.quoteId : null,
        })
        .select("id, booking_ref")
        .single();
      if (!insertError && created) {
        bookingId = created.id as string;
        bookingRef = created.booking_ref as string;
        break;
      }
      const message = insertError?.message ?? "";
      if (/booking_ref|duplicate key/i.test(message) && !/exclusion|bookings_no_double/i.test(message)) {
        bookingRef = generateBookingRef();
        continue;
      }
      if (/exclusion|bookings_no_double_booking/i.test(message)) {
        return {
          ok: false,
          status: 409,
          error: "That time was just taken, please pick another",
          slots: await freshSlots(admin, shop, provider.id, duration, buffer, date, now),
        };
      }
      return { ok: false, status: 400, error: "Could not save that booking. Please try again." };
    }
  }

  if (!bookingId) {
    return { ok: false, status: 500, error: "Could not create a booking reference." };
  }

  if (quote?.ok) {
    const { data: openRows } = await admin
      .from("bookings")
      .select("id, booking_ref, stripe_checkout_session_id, created_at, status")
      .eq("quote_id", quote.quoteId)
      .in("status", ["pending_payment", "confirmed"])
      .order("created_at", { ascending: true });
    const winner = (openRows ?? [])[0];
    if (winner && winner.id !== bookingId) {
      await admin
        .from("bookings")
        .update({ status: "expired", hold_expires_at: null })
        .eq("id", bookingId)
        .eq("status", "pending_payment");
      if (winner.status === "confirmed") {
        return { ok: false, status: 409, error: "This quote is already booked." };
      }
      if (winner.stripe_checkout_session_id) {
        const url = await getOpenCheckoutUrl(winner.stripe_checkout_session_id as string);
        if (url) {
          return {
            ok: true,
            checkoutUrl: url,
            confirmed: false,
            bookingRef: winner.booking_ref as string,
            dueNowPence,
            balancePence,
          };
        }
      }
      return { ok: false, status: 409, error: "This quote already has a booking in progress." };
    }
  }

  if (free) {
    try {
      await markQuoteBookedFromBooking(bookingId, admin);
      await sendBookingConfirmation(bookingId);
    } catch (caught) {
      console.error("[booking] confirmation send failed", {
        bookingId,
        error: caught instanceof Error ? caught.message : String(caught),
      });
    }
    return {
      ok: true,
      checkoutUrl: null,
      confirmed: true,
      bookingRef,
      dueNowPence: 0,
      balancePence: 0,
    };
  }

  if (!shop.connectedAccountId || !holdExpiresAt) {
    return { ok: false, status: 409, error: "Booking is not available right now." };
  }

  const pricing = await getActivePricing();
  // Fee rounding is round-half-up in computeApplicationFee. Seller transfer = amount − fee.
  const applicationFeePence = applicationFeeForCheckout({
    amountPence: dueNowPence,
    pricing,
    subscriptionStatus: shop.subscriptionStatus,
  });
  const sellerTransferPence = Math.max(0, dueNowPence - applicationFeePence);

  await admin
    .from("bookings")
    .update({
      application_fee_pence: applicationFeePence,
      seller_transfer_pence: sellerTransferPence,
    })
    .eq("id", bookingId);

  const session = await createBookingCheckoutSession({
    connectedAccountId: shop.connectedAccountId,
    bookingId,
    bookingRef,
    slug: shop.slug,
    serviceName: service.name as string,
    amountPence: dueNowPence,
    sellerTransferPence,
    expiresAtUnix: Math.floor(holdExpiresAt.getTime() / 1000),
    lang: quote?.ok ? quote.buyerLang : input.lang,
    cancelUrl: quote?.ok
      ? `${publicAppOrigin()}${quoteAccessPath(shop.slug, input.quoteRef ?? "")}`
      : null,
  });

  await admin
    .from("bookings")
    .update({ stripe_checkout_session_id: session.id })
    .eq("id", bookingId);

  if (!session.url) {
    return { ok: false, status: 500, error: "Could not start payment. Please try again." };
  }

  return {
    ok: true,
    checkoutUrl: session.url,
    confirmed: false,
    bookingRef,
    dueNowPence,
    balancePence,
  };
}
