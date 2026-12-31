import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

/** When a quote booking is confirmed, mark the quote booked. Conditional. */
export async function markQuoteBookedFromBooking(
  bookingId: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<void> {
  const { data: booking } = await supabase
    .from("bookings")
    .select("id, quote_id, service_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking?.quote_id) return;
  if (booking.status !== "confirmed" && booking.status !== "completed") return;
  await supabase
    .from("quotes")
    .update({
      status: "booked",
      accepted_at: new Date().toISOString(),
      booking_id: booking.id,
      service_id: booking.service_id,
    })
    .eq("id", booking.quote_id)
    .eq("status", "sent");
}

/** When a quote booking is cancelled, mark the quote cancelled. */
export async function markQuoteCancelledFromBooking(
  bookingId: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<void> {
  const { data: booking } = await supabase
    .from("bookings")
    .select("id, quote_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking?.quote_id) return;
  if (booking.status !== "cancelled") return;
  await supabase
    .from("quotes")
    .update({ status: "cancelled" })
    .eq("id", booking.quote_id)
    .in("status", ["sent", "booked"])
    .eq("booking_id", booking.id);
}

/**
 * If a quote booking is cancelled while the quote was still sent
 * (payment never confirmed), leave the quote sent so the buyer can retry.
 * Booked quotes become cancelled.
 */
export async function syncQuoteAfterBookingCancel(
  bookingId: string,
  supabase: SupabaseClient = createAdminClient(),
): Promise<void> {
  const { data: booking } = await supabase
    .from("bookings")
    .select("id, quote_id, status")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking?.quote_id || booking.status !== "cancelled") return;

  const { data: quote } = await supabase
    .from("quotes")
    .select("id, status, booking_id")
    .eq("id", booking.quote_id)
    .maybeSingle();
  if (!quote) return;
  if (quote.status === "booked" && quote.booking_id === booking.id) {
    await supabase
      .from("quotes")
      .update({ status: "cancelled" })
      .eq("id", quote.id)
      .eq("status", "booked")
      .eq("booking_id", booking.id);
  }
}
