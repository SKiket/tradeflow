import { redirect } from "next/navigation";

import { isBookingsEnabled } from "@/lib/bookings/feature-flag";
import { requireSeller } from "@/app/dashboard/require-seller";

export async function requireBookingsSeller() {
  const seller = await requireSeller();
  const { data } = await seller.supabase
    .from("businesses")
    .select("feature_flags, timezone, booking_min_notice_minutes, booking_max_advance_days, booking_slot_step_minutes, booking_free_cancel_hours, booking_policy_note, quote_valid_days")
    .eq("id", seller.businessId)
    .maybeSingle();
  if (!isBookingsEnabled(data?.feature_flags)) {
    redirect("/dashboard/settings");
  }
  return {
    ...seller,
    timezone: (data?.timezone as string) || "Europe/London",
    minNoticeMinutes: Number(data?.booking_min_notice_minutes ?? 120),
    maxAdvanceDays: Number(data?.booking_max_advance_days ?? 60),
    slotStepMinutes: Number(data?.booking_slot_step_minutes ?? 15),
    freeCancelHours: Number(data?.booking_free_cancel_hours ?? 24),
    policyNote:
      typeof data?.booking_policy_note === "string" ? data.booking_policy_note : "",
    quoteValidDays: Number(data?.quote_valid_days ?? 14),
  };
}
