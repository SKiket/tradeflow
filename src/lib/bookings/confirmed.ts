import { bookingManagePath } from "@/lib/bookings/manage-token";
import { loadPublicBookingShop } from "@/lib/bookings/public-shop";
import { createAdminClient } from "@/lib/supabase/admin";

export type PublicConfirmedBooking = {
  status: "confirmed" | "processing" | "unavailable";
  serviceName: string | null;
  startsAt: string | null;
  timezone: string;
  bookingRef: string | null;
  paidPence: number;
  balancePence: number;
  pricePence: number;
  managePath: string | null;
  freeCancelHours: number;
  policyNote: string | null;
};

/**
 * Look up one booking for the confirmed page.
 * Scoped to the shop slug. Never returns other bookings or internal ids.
 */
export async function loadConfirmedBooking(input: {
  slug: string;
  sessionId?: string | null;
  bookingRef?: string | null;
}): Promise<PublicConfirmedBooking | null> {
  const shop = await loadPublicBookingShop(input.slug);
  if (!shop) return null;

  const admin = createAdminClient();
  let query = admin
    .from("bookings")
    .select(
      "id, status, starts_at, booking_ref, paid_pence, price_pence_snapshot, deposit_pence_snapshot, service_id, stripe_checkout_session_id, quote_id",
    )
    .eq("business_id", shop.businessId);

  const sessionId = input.sessionId?.trim() ?? "";
  const bookingRef = input.bookingRef?.trim() ?? "";
  if (sessionId) {
    query = query.eq("stripe_checkout_session_id", sessionId);
  } else if (/^BK-[0-9A-F]{8}$/i.test(bookingRef)) {
    query = query.eq("booking_ref", bookingRef.toUpperCase());
  } else {
    return null;
  }

  const { data } = await query.maybeSingle();
  if (!data) return null;

  const { data: service } = await admin
    .from("services")
    .select("name")
    .eq("id", data.service_id)
    .eq("business_id", shop.businessId)
    .maybeSingle();

  const pricePence = Number(data.price_pence_snapshot ?? 0);
  const paidPence = Number(data.paid_pence ?? 0);
  const confirmed = data.status === "confirmed" || data.status === "completed";
  if (confirmed && data.quote_id && data.id) {
    const { markQuoteBookedFromBooking } = await import("@/lib/quotes/booking-hooks");
    await markQuoteBookedFromBooking(data.id as string, admin);
  }

  return {
    status: confirmed ? "confirmed" : data.status === "pending_payment" ? "processing" : "unavailable",
    serviceName: (service?.name as string | null) ?? null,
    startsAt: (data.starts_at as string | null) ?? null,
    timezone: shop.timezone,
    bookingRef: (data.booking_ref as string | null) ?? null,
    paidPence,
    balancePence: Math.max(0, pricePence - paidPence),
    pricePence,
    managePath:
      confirmed && data.booking_ref
        ? bookingManagePath(shop.slug, data.booking_ref as string)
        : null,
    freeCancelHours: shop.freeCancelHours,
    policyNote: shop.policyNote,
  };
}
