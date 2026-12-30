/**
 * Pure booking availability. No database and no clock — `now` is passed in.
 * Opening hours are local to the shop timezone and stay within one day.
 * Midnight-crossing intervals are ignored.
 */

import { addCalendarDays } from "@/lib/orders/delivery-estimate";

export type OpeningHoursInterval = {
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** Local "HH:MM" in the shop timezone. */
  start: string;
  end: string;
};

export type TimeOffInterval = {
  startsAt: string;
  endsAt: string;
};

export type BlockingBooking = {
  startsAt: string;
  endsAt: string;
  status: string;
  holdExpiresAt?: string | null;
};

export type AvailabilityService = {
  durationMinutes: number;
  bufferMinutes: number;
};

export type AvailableSlotsInput = {
  now: Date | string;
  timezone: string;
  service: AvailabilityService;
  openingHours: OpeningHoursInterval[];
  timeOff: TimeOffInterval[];
  blockingBookings: BlockingBooking[];
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  slotStepMinutes: number;
  fromDate: string;
  toDate: string;
};

export type DaySlots = {
  date: string;
  slots: string[];
};

export type SlotStillFreeInput = AvailableSlotsInput & {
  start: string;
};

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

type BusyInterval = {
  startMs: number;
  endMs: number;
};

const MINUTE_MS = 60_000;
const ISO_WEEKDAY: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function parseHm(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function ymdParts(ymd: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return null;
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function zonedParts(at: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function zonedYmd(at: Date, timeZone: string): string {
  const parts = zonedParts(at, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function zonedWeekday(ymd: string, timeZone: string): number {
  const noon = localWallTimeToUtc(ymd, 12 * 60, timeZone, "earlier");
  const at = noon ?? new Date(`${ymd}T12:00:00Z`);
  const weekday = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
  }).format(at);
  return ISO_WEEKDAY[weekday] ?? 1;
}

function offsetMs(at: Date, timeZone: string): number {
  const parts = zonedParts(at, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - at.getTime();
}

function matchesWallTime(
  at: Date,
  ymd: string,
  minutes: number,
  timeZone: string,
): boolean {
  const parts = zonedParts(at, timeZone);
  const date = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  return date === ymd && parts.hour * 60 + parts.minute === minutes;
}

/**
 * Convert a shop-local wall time to UTC.
 * Spring-forward gaps return null. Autumn overlaps keep one instant:
 * earlier for starts, later for interval ends.
 */
function localWallTimeToUtc(
  ymd: string,
  minutes: number,
  timeZone: string,
  prefer: "earlier" | "later",
): Date | null {
  const parsed = ymdParts(ymd);
  if (!parsed) return null;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  let utc = Date.UTC(parsed.year, parsed.month - 1, parsed.day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const off = offsetMs(new Date(utc), timeZone);
    utc = Date.UTC(parsed.year, parsed.month - 1, parsed.day, hour, minute, 0) - off;
  }
  const candidate = new Date(utc);
  if (!matchesWallTime(candidate, ymd, minutes, timeZone)) return null;

  const hourMs = 60 * MINUTE_MS;
  const earlier = new Date(candidate.getTime() - hourMs);
  const later = new Date(candidate.getTime() + hourMs);
  const earlierMatch = matchesWallTime(earlier, ymd, minutes, timeZone);
  const laterMatch = matchesWallTime(later, ymd, minutes, timeZone);
  if (prefer === "earlier" && earlierMatch) return earlier;
  if (prefer === "later" && laterMatch) return later;
  return candidate;
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function bookingBlocks(booking: BlockingBooking, nowMs: number): boolean {
  if (booking.status === "confirmed") return true;
  if (booking.status !== "pending_payment") return false;
  if (!booking.holdExpiresAt) return true;
  const expires = Date.parse(booking.holdExpiresAt);
  return Number.isFinite(expires) && expires > nowMs;
}

function busyIntervals(input: AvailableSlotsInput, nowMs: number): BusyInterval[] {
  const busy: BusyInterval[] = [];
  for (const off of input.timeOff) {
    const startMs = Date.parse(off.startsAt);
    const endMs = Date.parse(off.endsAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      busy.push({ startMs, endMs });
    }
  }
  for (const booking of input.blockingBookings) {
    if (!bookingBlocks(booking, nowMs)) continue;
    const startMs = Date.parse(booking.startsAt);
    const endMs = Date.parse(booking.endsAt);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      busy.push({ startMs, endMs });
    }
  }
  return busy;
}

function datesInclusive(fromDate: string, toDate: string): string[] {
  if (!ymdParts(fromDate) || !ymdParts(toDate) || fromDate > toDate) return [];
  const dates: string[] = [];
  let cursor = fromDate;
  while (cursor <= toDate) {
    dates.push(cursor);
    cursor = addCalendarDays(cursor, 1);
    if (dates.length > 400) break;
  }
  return dates;
}

function slotFits(
  startMs: number,
  blockMinutes: number,
  intervalStartMs: number,
  intervalEndMs: number,
  busy: BusyInterval[],
): boolean {
  const endMs = startMs + blockMinutes * MINUTE_MS;
  if (startMs < intervalStartMs || endMs > intervalEndMs) return false;
  return !busy.some((row) => overlaps(startMs, endMs, row.startMs, row.endMs));
}

function enumerateDaySlots(
  input: AvailableSlotsInput,
  date: string,
  now: Date,
  busy: BusyInterval[],
): string[] {
  const weekday = zonedWeekday(date, input.timezone);
  const duration = Math.max(0, input.service.durationMinutes);
  const buffer = Math.max(0, input.service.bufferMinutes);
  const blockMinutes = duration + buffer;
  const step = input.slotStepMinutes;
  if (blockMinutes <= 0 || step <= 0) return [];

  const noticeStart = now.getTime() + Math.max(0, input.minNoticeMinutes) * MINUTE_MS;
  const today = zonedYmd(now, input.timezone);
  const lastAdvance = addCalendarDays(today, Math.max(0, input.maxAdvanceDays));
  if (date < today || date > lastAdvance) return [];

  const starts = new Set<string>();
  for (const hours of input.openingHours) {
    if (hours.weekday !== weekday) continue;
    const openMin = parseHm(hours.start);
    const closeMin = parseHm(hours.end);
    if (openMin == null || closeMin == null) continue;
    // Opening hours stay inside one local day. Overnight ranges are ignored.
    if (closeMin <= openMin) continue;

    const intervalStart = localWallTimeToUtc(date, openMin, input.timezone, "earlier");
    const intervalEnd = localWallTimeToUtc(date, closeMin, input.timezone, "later");
    if (!intervalStart || !intervalEnd || intervalEnd.getTime() <= intervalStart.getTime()) {
      continue;
    }

    for (let minute = openMin; minute + blockMinutes <= closeMin; minute += step) {
      const start = localWallTimeToUtc(date, minute, input.timezone, "earlier");
      if (!start) continue;
      const startMs = start.getTime();
      if (startMs < noticeStart) continue;
      if (
        !slotFits(
          startMs,
          blockMinutes,
          intervalStart.getTime(),
          intervalEnd.getTime(),
          busy,
        )
      ) {
        continue;
      }
      starts.add(start.toISOString());
    }
  }

  return [...starts].sort();
}

/** Slot starts grouped by local date in the shop timezone. Deterministic and sorted. */
export function availableSlots(input: AvailableSlotsInput): DaySlots[] {
  const now = asDate(input.now);
  if (Number.isNaN(now.getTime())) return [];
  const busy = busyIntervals(input, now.getTime());
  return datesInclusive(input.fromDate, input.toDate).map((date) => ({
    date,
    slots: enumerateDaySlots(input, date, now, busy),
  }));
}

/** Re-check one start against the same rules used by availableSlots. */
export function isSlotStillFree(input: SlotStillFreeInput): boolean {
  const start = asDate(input.start);
  if (Number.isNaN(start.getTime())) return false;
  const date = zonedYmd(start, input.timezone);
  const days = availableSlots({
    ...input,
    fromDate: date,
    toDate: date,
  });
  const iso = start.toISOString();
  return days.some((day) => day.slots.includes(iso));
}
