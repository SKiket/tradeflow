import { refundDecision } from "@/lib/bookings/cancellation";
import { buyerCancelWarning } from "@/lib/bookings/policy-copy";
import { loadPublicBookingShop } from "@/lib/bookings/public-shop";
import { formatShopDateTime } from "@/lib/bookings/seller-time";
import { createAdminClient } from "@/lib/supabase/admin";

export type PublicManageBooking = {
  bookingRef: string;
  status: string;
  serviceName: string | null;
  startsAt: string;
  whenLabel: string;
  paidPence: number;
  balancePence: number;
  pricePence: number;
  refundedPence: number;
  refundStatus: string;
  freeCancelHours: number;
  policyNote: string | null;
  warning: string;
  lang: "en" | "fr";
  cancellable: boolean;
};

export async function loadManageBooking(input: {
  slug: string;
  bookingRef: string;
}): Promise<PublicManageBooking | null> {
  const shop = await loadPublicBookingShop(input.slug);
  if (!shop) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("bookings")
    .select(
      "status, starts_at, booking_ref, paid_pence, price_pence_snapshot, refunded_pence, refund_status, buyer_lang, service_id",
    )
    .eq("business_id", shop.businessId)
    .eq("booking_ref", input.bookingRef)
    .maybeSingle();
  if (!data) return null;

  const { data: service } = await admin
    .from("services")
    .select("name")
    .eq("id", data.service_id)
    .eq("business_id", shop.businessId)
    .maybeSingle();

  const lang = data.buyer_lang === "fr" ? "fr" : "en";
  const pricePence = Number(data.price_pence_snapshot ?? 0);
  const paidPence = Number(data.paid_pence ?? 0);
  const decision = refundDecision({
    now: new Date(),
    startsAt: data.starts_at as string,
    status: data.status as string,
    paidPence,
    freeCancelHours: shop.freeCancelHours,
    cancelledBy: "buyer",
  });

  return {
    bookingRef: data.booking_ref as string,
    status: data.status as string,
    serviceName: (service?.name as string | null) ?? null,
    startsAt: data.starts_at as string,
    whenLabel: formatShopDateTime(data.starts_at as string, shop.timezone, lang),
    paidPence,
    balancePence: Math.max(0, pricePence - paidPence),
    pricePence,
    refundedPence: Number(data.refunded_pence ?? 0),
    refundStatus: (data.refund_status as string) ?? "none",
    freeCancelHours: shop.freeCancelHours,
    policyNote: shop.policyNote,
    warning: buyerCancelWarning({
      refundPence: decision.refundPence,
      paidPence,
      freeCancelHours: shop.freeCancelHours,
      lang,
    }),
    lang,
    cancellable: decision.cancellable,
  };
}
