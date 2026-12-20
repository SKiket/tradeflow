/**
 * Seller pack-reminder windows (Step 34b-3a).
 * Calendar maths is Europe/London.
 */
import {
  isEnglandWalesBankHoliday,
  isoWeekdayFromYmd,
  londonClock,
  parseDispatchSchedule,
  type DispatchSchedule,
} from "@/lib/orders/delivery-estimate";
import { ORDER_STATUS } from "@/lib/orders/status";

/** Hours before cut-off when reminder 1 may send (cutoff-2 and cutoff-1). */
export const REMINDER_1_HOURS_BEFORE = [2, 1] as const;

/** First London hour when reminder 2 may send. */
export const REMINDER_2_FIRST_HOUR = 9;

/** Last London hour when reminder 2 may send. */
export const REMINDER_2_LAST_HOUR = 11;

/**
 * Turned on in 34b-3b when the system really buys labels for orders still
 * unpacked after reminder 2. Until then the reminder must NOT promise it.
 */
export const AUTO_BUY_UNPACKED_AFTER_REMINDER = false;

export type PackReminderSchedule =
  | DispatchSchedule
  | {
      dispatch_days?: unknown;
      dispatch_cutoff_hour?: unknown;
      dispatch_handling_days?: unknown;
    };

export type PackReminderOrder = {
  status?: string | null;
  delivery_method?: string | null;
  packed_at?: string | null;
  deleted_at?: string | null;
  dispatch_by?: string | null;
  pack_reminder_1_at?: string | null;
  pack_reminder_2_at?: string | null;
};

function resolveSchedule(schedule: PackReminderSchedule): DispatchSchedule {
  return "dispatchDays" in schedule && Array.isArray(schedule.dispatchDays)
    ? (schedule as DispatchSchedule)
    : parseDispatchSchedule(
        schedule as {
          dispatch_days?: unknown;
          dispatch_cutoff_hour?: unknown;
          dispatch_handling_days?: unknown;
        },
      );
}

export function isDispatchDayToday(
  now: Date,
  schedule: PackReminderSchedule,
): boolean {
  const parsed = resolveSchedule(schedule);
  const clock = londonClock(now);
  const weekday = isoWeekdayFromYmd(clock.ymd);
  if (!parsed.dispatchDays.includes(weekday)) return false;
  if (isEnglandWalesBankHoliday(clock.ymd)) return false;
  return true;
}

export function reminder1Due(
  now: Date,
  schedule: PackReminderSchedule,
): boolean {
  if (!isDispatchDayToday(now, schedule)) return false;
  const parsed = resolveSchedule(schedule);
  const hour = londonClock(now).hour;
  const first = Math.max(0, parsed.cutoffHour - REMINDER_1_HOURS_BEFORE[0]);
  const second = Math.max(0, parsed.cutoffHour - REMINDER_1_HOURS_BEFORE[1]);
  return hour === first || hour === second;
}

export function reminder2Due(
  now: Date,
  schedule: PackReminderSchedule,
): boolean {
  if (!isDispatchDayToday(now, schedule)) return false;
  const hour = londonClock(now).hour;
  return hour >= REMINDER_2_FIRST_HOUR && hour <= REMINDER_2_LAST_HOUR;
}

function dispatchByYmd(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.slice(0, 10);
}

function isOpenUnpackedDelivery(order: PackReminderOrder): boolean {
  return (
    order.status === ORDER_STATUS.PAID &&
    order.delivery_method === "delivery" &&
    order.packed_at == null &&
    order.deleted_at == null
  );
}

/** R1: unpacked paid delivery due today or earlier, reminder 1 not yet sent. */
export function isReminder1Order(
  order: PackReminderOrder,
  todayYmd: string,
): boolean {
  const due = dispatchByYmd(order.dispatch_by);
  return (
    isOpenUnpackedDelivery(order) &&
    due != null &&
    due <= todayYmd &&
    order.pack_reminder_1_at == null
  );
}

/** R2: unpacked paid delivery already late, reminder 2 not yet sent. */
export function isReminder2Order(
  order: PackReminderOrder,
  todayYmd: string,
): boolean {
  const due = dispatchByYmd(order.dispatch_by);
  return (
    isOpenUnpackedDelivery(order) &&
    due != null &&
    due < todayYmd &&
    order.pack_reminder_2_at == null
  );
}

export function cutoffClock(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}
