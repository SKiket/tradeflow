import { AUTO_REFUND_NOTE, REVERSAL_FAILED_NOTE } from "@/lib/bookings/payments";
import { ensureDefaultProvider } from "@/lib/bookings/default-provider";
import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { mondayOfWeek, shopYmd, weekDates } from "@/lib/bookings/seller-time";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { addCalendarDays } from "@/lib/orders/delivery-estimate";

import { DiaryClient, type DiaryBooking, type DiaryService } from "./diary-client";

export default async function BookingsDiaryPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const seller = await requireBookingsSeller();
  const params = await searchParams;
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const today = shopYmd(new Date(), seller.timezone);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.date ?? "") ? (params.date as string) : today;
  const monday = mondayOfWeek(date);
  const sunday = addCalendarDays(monday, 6);

  const provider = await ensureDefaultProvider(seller.supabase, seller.businessId);
  if ("error" in provider) {
    return <p className="text-sm text-destructive">{provider.error}</p>;
  }

  const rangeStart = `${monday}T00:00:00.000Z`;
  const rangeEnd = `${addCalendarDays(sunday, 1)}T23:59:59.000Z`;

  const [services, hours, timeOff, bookings, customers, autoRefunds, reversalFails, refundFails] = await Promise.all([
    seller.supabase
      .from("services")
      .select("id, name, duration_minutes, buffer_minutes, price_pence, active, deleted_at, quote_id")
      .eq("business_id", seller.businessId)
      .is("deleted_at", null)
      .eq("active", true)
      .order("name"),
    seller.supabase
      .from("opening_hours")
      .select("weekday, opens, closes")
      .eq("business_id", seller.businessId)
      .eq("provider_id", provider.id),
    seller.supabase
      .from("time_off")
      .select("starts_at, ends_at, reason, provider_id")
      .eq("business_id", seller.businessId)
      .lte("starts_at", rangeEnd)
      .gte("ends_at", rangeStart),
    seller.supabase
      .from("bookings")
      .select(
        "id, service_id, customer_id, buyer_name, buyer_phone_e164, starts_at, ends_at, status, price_pence_snapshot, paid_pence, booking_ref, notes, hold_expires_at, cancelled_by, refund_status, refunded_pence, refund_failed_reason",
      )
      .eq("business_id", seller.businessId)
      .gte("starts_at", rangeStart)
      .lte("starts_at", rangeEnd)
      .order("starts_at"),
    seller.supabase
      .from("customers")
      .select("id, name, phone_e164")
      .eq("business_id", seller.businessId)
      .is("deleted_at", null)
      .order("name")
      .limit(200),
    seller.supabase
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("business_id", seller.businessId)
      .eq("status", "cancelled")
      .like("notes", `%${AUTO_REFUND_NOTE}%`),
    seller.supabase
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("business_id", seller.businessId)
      .like("notes", `%${REVERSAL_FAILED_NOTE}%`),
    seller.supabase
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("business_id", seller.businessId)
      .eq("refund_status", "failed"),
  ]);

  const allServices = (services.data ?? []) as (DiaryService & { quote_id?: string | null })[];
  const serviceMap = new Map(allServices.map((row) => [row.id, row.name]));
  const publicServices = allServices.filter((row) => !row.quote_id);

  return (
    <DiaryClient
      lang={lang === "fr" ? "fr" : "en"}
      businessId={seller.businessId}
      timezone={seller.timezone}
      date={date}
      today={today}
      week={weekDates(monday)}
      services={publicServices}
      hours={(hours.data ?? []) as { weekday: number; opens: string; closes: string }[]}
      timeOff={
        (timeOff.data ?? []) as {
          starts_at: string;
          ends_at: string;
          reason: string | null;
        }[]
      }
      bookings={((bookings.data ?? []) as DiaryBooking[]).map((row) => ({
        ...row,
        service_name: serviceMap.get(row.service_id) ?? "",
      }))}
      customers={
        (customers.data ?? []) as { id: string; name: string | null; phone_e164: string }[]
      }
      hasHours={(hours.data ?? []).length > 0}
      slotStepMinutes={seller.slotStepMinutes}
      maxAdvanceDays={seller.maxAdvanceDays}
      autoRefundCount={autoRefunds.count ?? 0}
      reversalFailedCount={reversalFails.count ?? 0}
      refundFailedCount={refundFails.count ?? 0}
    />
  );
}
