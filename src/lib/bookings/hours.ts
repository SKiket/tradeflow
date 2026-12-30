import type { SupabaseClient } from "@supabase/supabase-js";

import { friendlyBookingDbError } from "@/lib/bookings/errors";
import type { DbWeekday } from "@/lib/bookings/types";

export type HoursIntervalInput = {
  weekday: number;
  opens: string;
  closes: string;
};

function parseHm(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.slice(0, 5));
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function validateWeekHours(
  intervals: HoursIntervalInput[],
): { ok: true; rows: { weekday: DbWeekday; opens: string; closes: string }[] } | { ok: false; error: string } {
  const rows: { weekday: DbWeekday; opens: string; closes: string }[] = [];
  for (const interval of intervals) {
    if (!Number.isInteger(interval.weekday) || interval.weekday < 0 || interval.weekday > 6) {
      return { ok: false, error: "Each interval needs a weekday from Monday to Sunday." };
    }
    const opens = interval.opens.slice(0, 5);
    const closes = interval.closes.slice(0, 5);
    const openMin = parseHm(opens);
    const closeMin = parseHm(closes);
    if (openMin == null || closeMin == null) {
      return { ok: false, error: "Enter opening and closing times as HH:MM." };
    }
    if (closeMin <= openMin) {
      return { ok: false, error: "Closing time must be after opening time." };
    }
    rows.push({ weekday: interval.weekday as DbWeekday, opens, closes });
  }

  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      if (rows[i].weekday !== rows[j].weekday) continue;
      const aStart = parseHm(rows[i].opens)!;
      const aEnd = parseHm(rows[i].closes)!;
      const bStart = parseHm(rows[j].opens)!;
      const bEnd = parseHm(rows[j].closes)!;
      if (aStart < bEnd && bStart < aEnd) {
        return { ok: false, error: "Those opening hours overlap. Adjust the times and save again." };
      }
    }
  }
  return { ok: true, rows };
}

/**
 * Replace one provider's week. Snapshot first; if the insert fails, restore
 * the previous rows so a rejected save cannot leave a half-edited week.
 */
export async function replaceProviderHours(
  supabase: SupabaseClient,
  input: {
    businessId: string;
    providerId: string;
    intervals: HoursIntervalInput[];
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = validateWeekHours(input.intervals);
  if (!parsed.ok) return parsed;

  const { data: existing, error: readError } = await supabase
    .from("opening_hours")
    .select("weekday, opens, closes")
    .eq("business_id", input.businessId)
    .eq("provider_id", input.providerId);
  if (readError) return { ok: false, error: friendlyBookingDbError(readError.message) };

  const snapshot = (existing ?? []).map((row) => ({
    business_id: input.businessId,
    provider_id: input.providerId,
    weekday: row.weekday,
    opens: String(row.opens).slice(0, 8),
    closes: String(row.closes).slice(0, 8),
  }));

  const { error: deleteError } = await supabase
    .from("opening_hours")
    .delete()
    .eq("business_id", input.businessId)
    .eq("provider_id", input.providerId);
  if (deleteError) return { ok: false, error: friendlyBookingDbError(deleteError.message) };

  if (parsed.rows.length > 0) {
    const { error: insertError } = await supabase.from("opening_hours").insert(
      parsed.rows.map((row) => ({
        business_id: input.businessId,
        provider_id: input.providerId,
        weekday: row.weekday,
        opens: row.opens,
        closes: row.closes,
      })),
    );
    if (insertError) {
      if (snapshot.length > 0) {
        await supabase.from("opening_hours").insert(snapshot);
      }
      return { ok: false, error: friendlyBookingDbError(insertError.message) };
    }
  }

  return { ok: true };
}

export function overlappingConfirmedBookings(
  bookings: { starts_at: string; ends_at: string; status: string; buyer_name: string | null; booking_ref: string }[],
  startsAt: string,
  endsAt: string,
) {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  return bookings.filter((row) => {
    if (row.status !== "confirmed" && row.status !== "pending_payment") return false;
    const bStart = Date.parse(row.starts_at);
    const bEnd = Date.parse(row.ends_at);
    return bStart < end && start < bEnd;
  });
}
