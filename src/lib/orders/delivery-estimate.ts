/**
 * Standard delivery estimates from the seller dispatch schedule (Step 34a-1).
 * Calendar maths is Europe/London. Dates are estimates, never promises.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveLang, t, type SupportedLang } from "@/lib/i18n";

export const LONDON_TZ = "Europe/London";

/** Standard transit working days after dispatch. Tune with live carrier data at go-live. */
export const TRANSIT_WORKING_DAYS = { min: 2, max: 3 } as const;

/** Next day transit working days after dispatch. Tune with live carrier data at go-live. */
export const NEXT_DAY_TRANSIT = { min: 1, max: 1 } as const;

export type DeliveryService = "standard" | "next_day";

export const DEFAULT_DISPATCH_DAYS = [1, 2, 3, 4, 5] as const;
export const DEFAULT_DISPATCH_CUTOFF_HOUR = 15;
export const DEFAULT_DISPATCH_HANDLING_DAYS = 0;

/** Last calendar year covered by ENGLAND_WALES_BANK_HOLIDAYS. */
export const BANK_HOLIDAY_LAST_YEAR = 2027;

/**
 * England & Wales bank holidays 2026–2027 from the official gov.uk list
 * (https://www.gov.uk/bank-holidays.json, england-and-wales).
 */
export const ENGLAND_WALES_BANK_HOLIDAYS: readonly string[] = [
  "2026-01-01", // New Year's Day
  "2026-04-03", // Good Friday
  "2026-04-06", // Easter Monday
  "2026-05-04", // Early May bank holiday
  "2026-05-25", // Spring bank holiday
  "2026-08-31", // Summer bank holiday
  "2026-12-25", // Christmas Day
  "2026-12-28", // Boxing Day (substitute)
  "2027-01-01", // New Year's Day
  "2027-03-26", // Good Friday
  "2027-03-29", // Easter Monday
  "2027-05-03", // Early May bank holiday
  "2027-05-31", // Spring bank holiday
  "2027-08-30", // Summer bank holiday
  "2027-12-27", // Christmas Day (substitute)
  "2027-12-28", // Boxing Day (substitute)
];

const HOLIDAY_SET = new Set(ENGLAND_WALES_BANK_HOLIDAYS);

let holidayCoverageWarned = false;

export type DispatchSchedule = {
  dispatchDays: number[];
  cutoffHour: number;
  handlingDays: number;
};

export type TransitWorkingDays = {
  min: number;
  max: number;
};

export type DeliveryEstimate = {
  dispatchBy: string;
  from: string;
  to: string;
};

export type LondonClock = {
  ymd: string;
  hour: number;
  isoWeekday: number;
};

const WEEKDAY_TO_ISO: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export function londonClock(at: Date): LondonClock {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const ymd = `${get("year")}-${get("month")}-${get("day")}`;
  const hour = Number.parseInt(get("hour"), 10);
  const isoWeekday = WEEKDAY_TO_ISO[get("weekday")] ?? isoWeekdayFromYmd(ymd);
  return {
    ymd,
    hour: Number.isFinite(hour) ? hour : 0,
    isoWeekday,
  };
}

export function isoWeekdayFromYmd(ymd: string): number {
  const [year, month, day] = ymd.split("-").map((part) => Number.parseInt(part, 10));
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

export function addCalendarDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map((part) => Number.parseInt(part, 10));
  const next = new Date(Date.UTC(year, month - 1, day + days));
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function warnIfBeyondHolidayCoverage(ymd: string) {
  const year = Number.parseInt(ymd.slice(0, 4), 10);
  if (year > BANK_HOLIDAY_LAST_YEAR && !holidayCoverageWarned) {
    holidayCoverageWarned = true;
    console.warn(
      `[delivery-estimate] order date ${ymd} is beyond bank-holiday coverage (${BANK_HOLIDAY_LAST_YEAR}); treating as no holidays`,
    );
  }
}

export function isEnglandWalesBankHoliday(ymd: string): boolean {
  warnIfBeyondHolidayCoverage(ymd);
  return HOLIDAY_SET.has(ymd);
}

export function parseDispatchDays(raw: unknown): number[] {
  const values = Array.isArray(raw) ? raw : [];
  const days = [
    ...new Set(
      values
        .map((value) =>
          typeof value === "number" ? value : Number.parseInt(String(value), 10),
        )
        .filter((value) => Number.isInteger(value) && value >= 1 && value <= 7),
    ),
  ].sort((a, b) => a - b);
  return days.length > 0 ? days : [...DEFAULT_DISPATCH_DAYS];
}

export function parseDispatchSchedule(row: {
  dispatch_days?: unknown;
  dispatch_cutoff_hour?: unknown;
  dispatch_handling_days?: unknown;
} | null | undefined): DispatchSchedule {
  const cutoffRaw =
    typeof row?.dispatch_cutoff_hour === "number"
      ? row.dispatch_cutoff_hour
      : Number.parseInt(String(row?.dispatch_cutoff_hour ?? ""), 10);
  const handlingRaw =
    typeof row?.dispatch_handling_days === "number"
      ? row.dispatch_handling_days
      : Number.parseInt(String(row?.dispatch_handling_days ?? ""), 10);
  return {
    dispatchDays: parseDispatchDays(row?.dispatch_days),
    cutoffHour:
      Number.isInteger(cutoffRaw) && cutoffRaw >= 0 && cutoffRaw <= 23
        ? cutoffRaw
        : DEFAULT_DISPATCH_CUTOFF_HOUR,
    handlingDays:
      Number.isInteger(handlingRaw) && handlingRaw >= 0 && handlingRaw <= 2
        ? handlingRaw
        : DEFAULT_DISPATCH_HANDLING_DAYS,
  };
}

export function defaultDispatchSchedule(): DispatchSchedule {
  return {
    dispatchDays: [...DEFAULT_DISPATCH_DAYS],
    cutoffHour: DEFAULT_DISPATCH_CUTOFF_HOUR,
    handlingDays: DEFAULT_DISPATCH_HANDLING_DAYS,
  };
}

/** Settings form: at least one ISO weekday. */
export function validateDispatchDays(days: number[]): string | null {
  const unique = [
    ...new Set(days.filter((day) => Number.isInteger(day) && day >= 1 && day <= 7)),
  ];
  if (unique.length === 0) return "Select at least one dispatch day.";
  return null;
}

function isSellerDispatchDay(ymd: string, dispatchDays: number[]): boolean {
  return (
    dispatchDays.includes(isoWeekdayFromYmd(ymd)) &&
    !isEnglandWalesBankHoliday(ymd)
  );
}

function isTransitWorkingDay(ymd: string): boolean {
  const weekday = isoWeekdayFromYmd(ymd);
  return weekday >= 1 && weekday <= 5 && !isEnglandWalesBankHoliday(ymd);
}

/** England & Wales working day: Monday–Friday, excluding bank holidays. */
export function isLondonWorkingDay(ymd: string): boolean {
  return isTransitWorkingDay(ymd);
}

/** Add N England & Wales working days after a London YYYY-MM-DD date. */
export function addLondonWorkingDays(fromYmd: string, workingDays: number): string {
  return addTransitWorkingDays(fromYmd, workingDays);
}

function nextSellerDispatchDay(ymd: string, dispatchDays: number[]): string {
  let cursor = addCalendarDays(ymd, 1);
  for (let i = 0; i < 21; i += 1) {
    if (isSellerDispatchDay(cursor, dispatchDays)) return cursor;
    cursor = addCalendarDays(cursor, 1);
  }
  return cursor;
}

function addTransitWorkingDays(fromYmd: string, workingDays: number): string {
  let cursor = fromYmd;
  let added = 0;
  const steps = Math.max(0, Math.floor(workingDays));
  while (added < steps) {
    cursor = addCalendarDays(cursor, 1);
    if (isTransitWorkingDay(cursor)) added += 1;
  }
  return cursor;
}

/**
 * Estimate dispatch and Standard delivery window for an order instant.
 * dispatchBy is a YYYY-MM-DD date in Europe/London.
 */
export function estimateDelivery(params: {
  at: Date;
  schedule: DispatchSchedule;
  transit?: TransitWorkingDays;
  service?: DeliveryService;
}): DeliveryEstimate {
  const schedule = parseDispatchSchedule({
    dispatch_days: params.schedule.dispatchDays,
    dispatch_cutoff_hour: params.schedule.cutoffHour,
    dispatch_handling_days: params.schedule.handlingDays,
  });
  const transit =
    params.transit ??
    (params.service === "next_day" ? NEXT_DAY_TRANSIT : TRANSIT_WORKING_DAYS);
  const clock = londonClock(params.at);
  warnIfBeyondHolidayCoverage(clock.ymd);

  let dispatchBy = clock.ymd;
  const canGoToday =
    isSellerDispatchDay(clock.ymd, schedule.dispatchDays) &&
    clock.hour < schedule.cutoffHour;
  if (!canGoToday) {
    dispatchBy = nextSellerDispatchDay(clock.ymd, schedule.dispatchDays);
  }

  for (let i = 0; i < schedule.handlingDays; i += 1) {
    dispatchBy = nextSellerDispatchDay(dispatchBy, schedule.dispatchDays);
  }

  const minDays = Math.max(0, Math.floor(transit.min));
  const maxDays = Math.max(minDays, Math.floor(transit.max));
  return {
    dispatchBy,
    from: addTransitWorkingDays(dispatchBy, minDays),
    to: addTransitWorkingDays(dispatchBy, maxDays),
  };
}

function ymdToUtcNoon(ymd: string): Date {
  const [year, month, day] = ymd.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
}

function localeFor(lang: string | null | undefined): string {
  return resolveLang(lang) === "fr" ? "fr-FR" : "en-GB";
}

function formatDayMonth(
  ymd: string,
  lang: string | null | undefined,
  withMonth: boolean,
): string {
  const date = ymdToUtcNoon(ymd);
  const weekday = new Intl.DateTimeFormat(localeFor(lang), {
    weekday: "short",
    timeZone: "UTC",
  }).format(date);
  const day = new Intl.DateTimeFormat(localeFor(lang), {
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
  if (!withMonth) return `${weekday} ${day}`;
  const month = new Intl.DateTimeFormat(localeFor(lang), {
    month: "short",
    timeZone: "UTC",
  }).format(date);
  return `${weekday} ${day} ${month}`;
}

/** Buyer/seller date window, e.g. "Wed 23 – Thu 24 Dec" or a single date. */
export function formatEstimateWindow(
  from: string,
  to: string,
  lang: string | null | undefined = "en",
): string {
  if (!from) return "";
  let window: string;
  if (!to || from === to) window = formatDayMonth(from, lang, true);
  else {
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    window = sameMonth
      ? `${formatDayMonth(from, lang, false)} – ${formatDayMonth(to, lang, true)}`
      : `${formatDayMonth(from, lang, true)} – ${formatDayMonth(to, lang, true)}`;
  }
  // French short months already end with a period ("juil."); never add another.
  return window.replace(/\.\.+$/g, ".");
}

export function formatDispatchByDate(
  ymd: string,
  lang: string | null | undefined = "en",
): string {
  return formatDayMonth(ymd, lang, true);
}

export function estimateWindowLabel(
  estimate: Pick<DeliveryEstimate, "from" | "to">,
  lang: string | null | undefined = "en",
): string {
  return formatEstimateWindow(estimate.from, estimate.to, lang);
}

export function liveStandardEstimate(
  schedule: DispatchSchedule,
  at: Date = new Date(),
): DeliveryEstimate {
  return liveServiceEstimate(schedule, "standard", at);
}

export function liveServiceEstimate(
  schedule: DispatchSchedule,
  service: DeliveryService = "standard",
  at: Date = new Date(),
): DeliveryEstimate {
  return estimateDelivery({
    at,
    schedule,
    service,
  });
}

export async function loadDispatchSchedule(
  supabase: SupabaseClient,
  businessId: string,
): Promise<DispatchSchedule> {
  const withSchedule = await supabase
    .from("businesses")
    .select("dispatch_days, dispatch_cutoff_hour, dispatch_handling_days")
    .eq("id", businessId)
    .maybeSingle();
  if (withSchedule.error || !withSchedule.data) {
    return defaultDispatchSchedule();
  }
  return parseDispatchSchedule(withSchedule.data);
}

export function trackingShowsExpectedDelivery(params: {
  deliveryMethod: string | null | undefined;
  status: string;
  estimatedFrom: string | null | undefined;
  estimatedTo: string | null | undefined;
}): boolean {
  if (params.deliveryMethod !== "delivery") return false;
  if (!params.estimatedFrom || !params.estimatedTo) return false;
  if (params.status === "DELIVERED") return false;
  return true;
}

export function expectedDeliveryLine(
  from: string,
  to: string,
  lang: SupportedLang | string = "en",
): string {
  return t("tracking.expected_delivery", lang, {
    window: formatEstimateWindow(from, to, lang),
  });
}
