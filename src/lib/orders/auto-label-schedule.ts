/**
 * Whether packed orders should be auto-labelled now (Step 34b-2d).
 * Hourly cron retries a missed run with no extra state: buying is idempotent per parcel.
 */
import {
  isEnglandWalesBankHoliday,
  isoWeekdayFromYmd,
  londonClock,
  parseDispatchSchedule,
  type DispatchSchedule,
} from "@/lib/orders/delivery-estimate";

/** later packed orders wait for the next dispatch day */
export const AUTO_LABEL_LAST_HOUR = 21;

export function shouldAutoBuyNow(params: {
  now: Date;
  schedule: DispatchSchedule | {
    dispatch_days?: unknown;
    dispatch_cutoff_hour?: unknown;
    dispatch_handling_days?: unknown;
  };
}): boolean {
  const schedule =
    "dispatchDays" in params.schedule && Array.isArray(params.schedule.dispatchDays)
      ? (params.schedule as DispatchSchedule)
      : parseDispatchSchedule(
          params.schedule as {
            dispatch_days?: unknown;
            dispatch_cutoff_hour?: unknown;
            dispatch_handling_days?: unknown;
          },
        );
  const clock = londonClock(params.now);
  const weekday = isoWeekdayFromYmd(clock.ymd);
  if (!schedule.dispatchDays.includes(weekday)) return false;
  if (isEnglandWalesBankHoliday(clock.ymd)) return false;
  return clock.hour >= schedule.cutoffHour && clock.hour <= AUTO_LABEL_LAST_HOUR;
}
