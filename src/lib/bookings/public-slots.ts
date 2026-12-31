import { availableSlots } from "@/lib/bookings/availability";
import { ensureDefaultProvider } from "@/lib/bookings/default-provider";
import { expireStaleHolds } from "@/lib/bookings/holds";
import { loadAvailabilityInput } from "@/lib/bookings/load-availability";
import { loadPublicBookingShop, loadQuoteBookingShop } from "@/lib/bookings/public-shop";
import { requireQuoteAccess } from "@/lib/quotes/access";
import { shopYmd } from "@/lib/bookings/seller-time";
import type { DaySlots } from "@/lib/bookings/types";
import { addCalendarDays } from "@/lib/orders/delivery-estimate";
import { createAdminClient } from "@/lib/supabase/admin";

export async function listPublicSlots(input: {
  slug: string;
  serviceId: string;
  fromDate?: string;
  toDate?: string;
  now?: Date;
  quoteRef?: string | null;
  quoteToken?: string | null;
}): Promise<
  | { ok: true; timezone: string; days: DaySlots[] }
  | { ok: false; status: number; error: string }
> {
  const quoteRef = input.quoteRef?.trim() ?? "";
  const quoteToken = input.quoteToken?.trim() ?? "";
  let serviceId = input.serviceId;
  let shop;
  if (quoteRef || quoteToken) {
    const access = await requireQuoteAccess({
      slug: input.slug,
      quoteRef,
      token: quoteToken,
    });
    if (!access.ok) return access;
    if (access.quote.status !== "sent" || !access.quote.service_id) {
      return { ok: false, status: 409, error: "Accept the quote before choosing a time." };
    }
    if (input.serviceId && input.serviceId !== access.quote.service_id) {
      return { ok: false, status: 403, error: "This quote cannot book that service." };
    }
    serviceId = access.quote.service_id;
    shop = await loadQuoteBookingShop(input.slug);
  } else {
    shop = await loadPublicBookingShop(input.slug);
  }
  if (!shop) return { ok: false, status: 404, error: "Shop not found." };
  if (!shop.available) {
    return { ok: false, status: 409, error: "Booking is not available right now." };
  }

  const admin = createAdminClient();
  const { data: service } = await admin
    .from("services")
    .select("id, duration_minutes, buffer_minutes, active, deleted_at, quote_id")
    .eq("id", serviceId)
    .eq("business_id", shop.businessId)
    .maybeSingle();
  if (!service || service.deleted_at || service.active === false) {
    return { ok: false, status: 400, error: "Choose a service that is still available." };
  }
  if (!quoteRef && service.quote_id) {
    return { ok: false, status: 400, error: "Choose a service that is still available." };
  }

  const provider = await ensureDefaultProvider(admin, shop.businessId);
  if ("error" in provider) {
    return { ok: false, status: 500, error: "Could not load times. Please try again." };
  }

  const now = input.now ?? new Date();
  await expireStaleHolds(admin, provider.id, now);

  const today = shopYmd(now, shop.timezone);
  const last = addCalendarDays(today, shop.maxAdvanceDays);
  const fromDate =
    input.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) ? input.fromDate : today;
  const toDate =
    input.toDate && /^\d{4}-\d{2}-\d{2}$/.test(input.toDate) ? input.toDate : last;

  const loaded = await loadAvailabilityInput(admin, {
    businessId: shop.businessId,
    providerId: provider.id,
    durationMinutes: Number(service.duration_minutes),
    bufferMinutes: Number(service.buffer_minutes ?? 0),
    fromDate,
    toDate,
    now,
  });
  if ("error" in loaded) {
    return { ok: false, status: 500, error: "Could not load times. Please try again." };
  }

  const days = availableSlots(loaded).filter((day) => day.slots.length > 0);
  return { ok: true, timezone: shop.timezone, days };
}
