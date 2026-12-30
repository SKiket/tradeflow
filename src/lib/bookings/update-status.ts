import type { SupabaseClient } from "@supabase/supabase-js";

import { canTransitionBooking } from "@/lib/bookings/status";
import { friendlyBookingDbError } from "@/lib/bookings/errors";

export async function updateSellerBookingStatus(
  supabase: SupabaseClient,
  input: {
    businessId: string;
    bookingId: string;
    status: "completed" | "no_show" | "cancelled";
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("bookings")
    .select("id, status")
    .eq("id", input.bookingId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (error) return { ok: false, error: friendlyBookingDbError(error.message) };
  if (!data) return { ok: false, error: "Booking not found." };
  if (!canTransitionBooking(data.status as string, input.status)) {
    return { ok: false, error: "That booking can no longer be changed." };
  }
  const { error: updateError } = await supabase
    .from("bookings")
    .update({ status: input.status })
    .eq("id", input.bookingId)
    .eq("business_id", input.businessId);
  if (updateError) return { ok: false, error: friendlyBookingDbError(updateError.message) };
  return { ok: true };
}

export async function updateSellerBookingNotes(
  supabase: SupabaseClient,
  input: { businessId: string; bookingId: string; notes: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const notes = input.notes.trim();
  if (notes.length > 500) return { ok: false, error: "Notes can be at most 500 characters." };
  const { data, error } = await supabase
    .from("bookings")
    .select("id")
    .eq("id", input.bookingId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (error) return { ok: false, error: friendlyBookingDbError(error.message) };
  if (!data) return { ok: false, error: "Booking not found." };
  const { error: updateError } = await supabase
    .from("bookings")
    .update({ notes: notes || null })
    .eq("id", input.bookingId)
    .eq("business_id", input.businessId);
  if (updateError) return { ok: false, error: friendlyBookingDbError(updateError.message) };
  return { ok: true };
}
