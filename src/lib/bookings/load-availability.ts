import type { SupabaseClient } from "@supabase/supabase-js";

import {
  availableSlots,
  isSlotStillFree,
  type AvailableSlotsInput,
} from "@/lib/bookings/availability";
import { openingHoursRowToEngine, type OpeningHoursRow } from "@/lib/bookings/types";

export type ShopBookingSettings = {
  timezone: string;
  booking_min_notice_minutes: number;
  booking_max_advance_days: number;
  booking_slot_step_minutes: number;
};

export async function loadShopBookingSettings(
  supabase: SupabaseClient,
  businessId: string,
): Promise<ShopBookingSettings | null> {
  const { data, error } = await supabase
    .from("businesses")
    .select(
      "timezone, booking_min_notice_minutes, booking_max_advance_days, booking_slot_step_minutes",
    )
    .eq("id", businessId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    timezone: (data.timezone as string) || "Europe/London",
    booking_min_notice_minutes: Number(data.booking_min_notice_minutes ?? 120),
    booking_max_advance_days: Number(data.booking_max_advance_days ?? 60),
    booking_slot_step_minutes: Number(data.booking_slot_step_minutes ?? 15),
  };
}

export async function loadAvailabilityInput(
  supabase: SupabaseClient,
  input: {
    businessId: string;
    providerId: string;
    durationMinutes: number;
    bufferMinutes: number;
    fromDate: string;
    toDate: string;
    now?: Date;
    sellerBooking?: boolean;
    ignoreBookingId?: string;
  },
): Promise<AvailableSlotsInput | { error: string }> {
  const settings = await loadShopBookingSettings(supabase, input.businessId);
  if (!settings) return { error: "Could not load shop booking settings." };

  const [hours, timeOff, bookings] = await Promise.all([
    supabase
      .from("opening_hours")
      .select("id, business_id, provider_id, weekday, opens, closes")
      .eq("business_id", input.businessId)
      .eq("provider_id", input.providerId),
    supabase
      .from("time_off")
      .select("starts_at, ends_at, provider_id")
      .eq("business_id", input.businessId),
    supabase
      .from("bookings")
      .select("id, starts_at, ends_at, status, hold_expires_at, provider_id")
      .eq("business_id", input.businessId)
      .eq("provider_id", input.providerId),
  ]);

  if (hours.error) return { error: hours.error.message };
  if (timeOff.error) return { error: timeOff.error.message };
  if (bookings.error) return { error: bookings.error.message };

  return {
    now: input.now ?? new Date(),
    timezone: settings.timezone,
    service: {
      durationMinutes: input.durationMinutes,
      bufferMinutes: input.bufferMinutes,
    },
    openingHours: ((hours.data ?? []) as OpeningHoursRow[]).map(openingHoursRowToEngine),
    timeOff: (timeOff.data ?? [])
      .filter((row) => row.provider_id == null || row.provider_id === input.providerId)
      .map((row) => ({
        startsAt: row.starts_at as string,
        endsAt: row.ends_at as string,
      })),
    blockingBookings: (bookings.data ?? [])
      .filter((row) => row.id !== input.ignoreBookingId)
      .map((row) => ({
        startsAt: row.starts_at as string,
        endsAt: row.ends_at as string,
        status: row.status === "completed" ? "confirmed" : (row.status as string),
        holdExpiresAt: (row.hold_expires_at as string | null) ?? null,
      })),
    minNoticeMinutes: input.sellerBooking ? 0 : settings.booking_min_notice_minutes,
    maxAdvanceDays: settings.booking_max_advance_days,
    slotStepMinutes: settings.booking_slot_step_minutes,
    fromDate: input.fromDate,
    toDate: input.toDate,
  };
}

export { availableSlots, isSlotStillFree };
