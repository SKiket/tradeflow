import type { SupabaseClient } from "@supabase/supabase-js";

import { isSlotStillFree } from "@/lib/bookings/availability";
import { ensureDefaultProvider } from "@/lib/bookings/default-provider";
import { friendlyBookingDbError } from "@/lib/bookings/errors";
import { loadAvailabilityInput } from "@/lib/bookings/load-availability";
import { amountDueNowPence } from "@/lib/bookings/payment-due";
import { shopYmd } from "@/lib/bookings/seller-time";
import type {
  BookingPaymentOverride,
  DepositType,
  PaymentMode,
} from "@/lib/bookings/types";
import { findOrCreateCustomer } from "@/lib/channels/normaliser";
import { touchCustomerLastActivity } from "@/lib/customers/last-activity";
import { generateBookingRef } from "@/lib/bookings/booking-ref";
import { sendBookingConfirmation } from "@/lib/bookings/messages";
import { parseBuyerPhone } from "@/lib/storefront/phone";

const MINUTE_MS = 60_000;

export type ManualBookingInput = {
  businessId: string;
  serviceId: string;
  startsAt: string;
  customerId?: string | null;
  buyerName: string;
  buyerPhone: string;
  overrideHours?: boolean;
  notes?: string | null;
  sendConfirmation?: boolean;
  buyerLang?: string | null;
};

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number) {
  return aStart < bEnd && bStart < aEnd;
}

async function overlappingBooking(
  supabase: SupabaseClient,
  input: {
    providerId: string;
    startsAt: string;
    endsAt: string;
    ignoreBookingId?: string;
  },
) {
  const { data, error } = await supabase
    .from("bookings")
    .select("id, starts_at, ends_at, status, hold_expires_at")
    .eq("provider_id", input.providerId)
    .in("status", ["pending_payment", "confirmed", "completed"]);
  if (error) return { error: error.message };
  const start = Date.parse(input.startsAt);
  const end = Date.parse(input.endsAt);
  const now = Date.now();
  const hit = (data ?? []).some((row) => {
    if (row.id === input.ignoreBookingId) return false;
    if (row.status === "pending_payment" && row.hold_expires_at) {
      const expires = Date.parse(row.hold_expires_at as string);
      if (Number.isFinite(expires) && expires <= now) return false;
    }
    return overlaps(start, end, Date.parse(row.starts_at as string), Date.parse(row.ends_at as string));
  });
  return { hit };
}

export async function createManualBooking(
  seller: SupabaseClient,
  admin: SupabaseClient,
  input: ManualBookingInput,
): Promise<
  | { ok: true; bookingId: string; bookingRef: string }
  | { ok: false; error: string; status: number }
> {
  const { data: service, error: serviceError } = await seller
    .from("services")
    .select(
      "id, business_id, duration_minutes, buffer_minutes, price_pence, payment_mode, deposit_type, deposit_value, active, deleted_at, quote_id",
    )
    .eq("id", input.serviceId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (serviceError) return { ok: false, error: serviceError.message, status: 500 };
  if (!service || service.deleted_at || service.active === false || service.quote_id) {
    return { ok: false, error: "Choose an active service.", status: 400 };
  }

  const provider = await ensureDefaultProvider(seller, input.businessId);
  if ("error" in provider) return { ok: false, error: provider.error, status: 500 };

  const start = new Date(input.startsAt);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, error: "Choose a valid time.", status: 400 };
  }
  const duration = Number(service.duration_minutes);
  const buffer = Number(service.buffer_minutes ?? 0);
  const endsAt = new Date(start.getTime() + (duration + buffer) * MINUTE_MS).toISOString();
  const startsAt = start.toISOString();

  const settings = await seller
    .from("businesses")
    .select("timezone")
    .eq("id", input.businessId)
    .maybeSingle();
  const timezone = (settings.data?.timezone as string) || "Europe/London";
  const date = shopYmd(start, timezone);

  if (input.overrideHours) {
    const overlap = await overlappingBooking(admin, {
      providerId: provider.id,
      startsAt,
      endsAt,
    });
    if ("error" in overlap && overlap.error) {
      return { ok: false, error: overlap.error, status: 500 };
    }
    if (overlap.hit) return { ok: false, error: "That time was just taken.", status: 409 };
  } else {
    const loaded = await loadAvailabilityInput(seller, {
      businessId: input.businessId,
      providerId: provider.id,
      durationMinutes: duration,
      bufferMinutes: buffer,
      fromDate: date,
      toDate: date,
      sellerBooking: true,
    });
    if ("error" in loaded) return { ok: false, error: loaded.error, status: 500 };
    if (!isSlotStillFree({ ...loaded, start: startsAt })) {
      return { ok: false, error: "That time is not free.", status: 409 };
    }
  }

  let customerId = input.customerId ?? null;
  let buyerName = input.buyerName.trim();
  let phone = parseBuyerPhone(input.buyerPhone);
  if (customerId) {
    const { data: customer } = await seller
      .from("customers")
      .select("id, name, phone_e164, booking_payment_override")
      .eq("id", customerId)
      .eq("business_id", input.businessId)
      .maybeSingle();
    if (!customer) return { ok: false, error: "Customer not found.", status: 404 };
    buyerName = buyerName || ((customer.name as string | null) ?? "");
    phone = { ok: true, e164: customer.phone_e164 as string };
  }
  if (!phone.ok) return { ok: false, error: phone.error, status: 400 };
  if (!buyerName) return { ok: false, error: "Enter the customer's name.", status: 400 };

  const found = await findOrCreateCustomer(admin, {
    businessId: input.businessId,
    phoneE164: phone.e164,
    name: buyerName,
    channel: "booking",
  });
  if (found.status !== "ok") return { ok: false, error: found.reason, status: 500 };
  customerId = found.customerId;

  const { data: customerRow } = await admin
    .from("customers")
    .select("booking_payment_override")
    .eq("id", customerId)
    .maybeSingle();

  const pricePence = Number(service.price_pence);
  const paymentMode = service.payment_mode as PaymentMode;
  const due = amountDueNowPence({
    pricePence,
    paymentMode,
    depositType: service.deposit_type as DepositType,
    depositValue: Number(service.deposit_value),
    customerOverride: (customerRow?.booking_payment_override as BookingPaymentOverride | null) ?? null,
  });

  let bookingRef = generateBookingRef();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data: created, error: insertError } = await admin
      .from("bookings")
      .insert({
        business_id: input.businessId,
        provider_id: provider.id,
        service_id: service.id,
        customer_id: customerId,
        buyer_name: buyerName,
        buyer_phone_e164: phone.e164,
        starts_at: startsAt,
        ends_at: endsAt,
        status: "confirmed",
        price_pence_snapshot: pricePence,
        payment_mode_snapshot: paymentMode,
        deposit_pence_snapshot: due,
        paid_pence: 0,
        booking_ref: bookingRef,
        notes: input.notes?.trim() || null,
        buyer_lang: input.buyerLang === "fr" ? "fr" : "en",
      })
      .select("id, booking_ref")
      .single();
    if (!insertError && created) {
      await touchCustomerLastActivity(admin, customerId);
      if (input.sendConfirmation !== false) {
        try {
          await sendBookingConfirmation(created.id as string);
        } catch (caught) {
          console.error("[booking] manual confirmation send failed", {
            bookingId: created.id,
            error: caught instanceof Error ? caught.message : String(caught),
          });
        }
      }
      return { ok: true, bookingId: created.id as string, bookingRef: created.booking_ref as string };
    }
    const message = insertError?.message ?? "";
    if (/booking_ref|duplicate/i.test(message) && !/exclusion|bookings_no_double/i.test(message)) {
      bookingRef = generateBookingRef();
      continue;
    }
    if (/exclusion|bookings_no_double_booking/i.test(message)) {
      return { ok: false, error: "That time was just taken.", status: 409 };
    }
    return { ok: false, error: friendlyBookingDbError(message), status: 400 };
  }
  return { ok: false, error: "Could not create a booking reference.", status: 500 };
}

export async function rescheduleManualBooking(
  seller: SupabaseClient,
  admin: SupabaseClient,
  input: {
    businessId: string;
    bookingId: string;
    startsAt: string;
    overrideHours?: boolean;
  },
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data: booking, error } = await seller
    .from("bookings")
    .select("id, business_id, provider_id, service_id, status, starts_at, ends_at")
    .eq("id", input.bookingId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message, status: 500 };
  if (!booking) return { ok: false, error: "Booking not found.", status: 404 };
  if (booking.status !== "pending_payment" && booking.status !== "confirmed") {
    return { ok: false, error: "That booking can no longer be moved.", status: 400 };
  }

  const { data: service } = await seller
    .from("services")
    .select("duration_minutes, buffer_minutes")
    .eq("id", booking.service_id)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (!service) return { ok: false, error: "Service not found.", status: 404 };

  const start = new Date(input.startsAt);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, error: "Choose a valid time.", status: 400 };
  }
  const duration = Number(service.duration_minutes);
  const buffer = Number(service.buffer_minutes ?? 0);
  const startsAt = start.toISOString();
  const endsAt = new Date(start.getTime() + (duration + buffer) * MINUTE_MS).toISOString();

  const settings = await seller
    .from("businesses")
    .select("timezone")
    .eq("id", input.businessId)
    .maybeSingle();
  const timezone = (settings.data?.timezone as string) || "Europe/London";
  const date = shopYmd(start, timezone);

  if (input.overrideHours) {
    const overlap = await overlappingBooking(admin, {
      providerId: booking.provider_id as string,
      startsAt,
      endsAt,
      ignoreBookingId: booking.id as string,
    });
    if ("error" in overlap && overlap.error) {
      return { ok: false, error: overlap.error, status: 500 };
    }
    if (overlap.hit) return { ok: false, error: "That time was just taken.", status: 409 };
  } else {
    const loaded = await loadAvailabilityInput(seller, {
      businessId: input.businessId,
      providerId: booking.provider_id as string,
      durationMinutes: duration,
      bufferMinutes: buffer,
      fromDate: date,
      toDate: date,
      sellerBooking: true,
      ignoreBookingId: booking.id as string,
    });
    if ("error" in loaded) return { ok: false, error: loaded.error, status: 500 };
    if (!isSlotStillFree({ ...loaded, start: startsAt })) {
      return { ok: false, error: "That time is not free.", status: 409 };
    }
  }

  const { error: updateError } = await admin
    .from("bookings")
    .update({ starts_at: startsAt, ends_at: endsAt })
    .eq("id", booking.id)
    .eq("business_id", input.businessId);
  if (updateError) {
    if (/exclusion|bookings_no_double_booking/i.test(updateError.message)) {
      return { ok: false, error: "That time was just taken.", status: 409 };
    }
    return { ok: false, error: friendlyBookingDbError(updateError.message), status: 400 };
  }
  return { ok: true };
}
