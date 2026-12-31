import type { SupabaseClient } from "@supabase/supabase-js";

import {
  sendBookingReminder,
  type BookingSend,
} from "@/lib/bookings/messages";

const HOUR_MS = 60 * 60 * 1000;
const RUN_LIMIT = 40;

export type BookingReminderRun = {
  selected: number;
  sent: number;
  skippedShortNotice: number;
  skippedUnapproved: number;
  failures: number;
};

export async function runBookingReminders(
  supabase: SupabaseClient,
  options?: { now?: Date; send?: BookingSend; limit?: number },
): Promise<BookingReminderRun> {
  const now = options?.now ?? new Date();
  const from = new Date(now.getTime() + 23 * HOUR_MS).toISOString();
  const to = new Date(now.getTime() + 25 * HOUR_MS).toISOString();
  const limit = options?.limit ?? RUN_LIMIT;

  const { data, error } = await supabase
    .from("bookings")
    .select("id, starts_at, created_at, reminder_sent_at, status")
    .eq("status", "confirmed")
    .is("reminder_sent_at", null)
    .gte("starts_at", from)
    .lte("starts_at", to)
    .order("starts_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`booking-reminders lookup failed: ${error.message}`);

  const counts: BookingReminderRun = {
    selected: 0,
    sent: 0,
    skippedShortNotice: 0,
    skippedUnapproved: 0,
    failures: 0,
  };

  for (const row of data ?? []) {
    const starts = Date.parse(row.starts_at as string);
    const created = Date.parse(row.created_at as string);
    if (!(starts - created >= 24 * HOUR_MS)) {
      counts.skippedShortNotice += 1;
      continue;
    }
    counts.selected += 1;
    const result = await sendBookingReminder(row.id as string, {
      supabase,
      send: options?.send,
    });
    if (result.sent) counts.sent += 1;
    else if (result.reason === "template_not_approved") counts.skippedUnapproved += 1;
    else if (result.reason !== "already_sent") counts.failures += 1;
  }

  return counts;
}
