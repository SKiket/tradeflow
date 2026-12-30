import { addCalendarDays } from "@/lib/orders/delivery-estimate";

export function shopYmd(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function shopHm(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

export function formatShopDateTime(
  iso: string,
  timeZone: string,
  lang: "en" | "fr" = "en",
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-GB" : "en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

export function formatShopTime(iso: string, timeZone: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return shopHm(at, timeZone);
}

export function formatShopDayHeading(
  ymd: string,
  timeZone: string,
  lang: "en" | "fr" = "en",
): string {
  const noon = zonedLocalToUtc(ymd, "12:00", timeZone);
  if (!noon) return ymd;
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-GB" : "en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(noon);
}

export function mondayOfWeek(ymd: string): string {
  const [year, month, day] = ymd.split("-").map((part) => Number(part));
  const utc = new Date(Date.UTC(year, month - 1, day));
  const weekday = utc.getUTCDay(); // 0 Sun
  const back = weekday === 0 ? 6 : weekday - 1;
  return addCalendarDays(ymd, -back);
}

export function weekDates(monday: string): string[] {
  return [0, 1, 2, 3, 4, 5, 6].map((offset) => addCalendarDays(monday, offset));
}

function matchesWall(
  at: Date,
  ymd: string,
  hm: string,
  timeZone: string,
): boolean {
  return shopYmd(at, timeZone) === ymd && shopHm(at, timeZone) === hm;
}

/** Convert a shop-local date + HH:MM to UTC. Spring-forward gaps return null. */
export function zonedLocalToUtc(
  ymd: string,
  hm: string,
  timeZone: string,
): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(hm);
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(utc));
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value ?? "0");
    const asUtc = Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour"),
      get("minute"),
      get("second"),
    );
    utc = Date.UTC(year, month - 1, day, hour, minute, 0) - (asUtc - utc);
  }
  const candidate = new Date(utc);
  if (!matchesWall(candidate, ymd, hm, timeZone)) return null;
  const earlier = new Date(candidate.getTime() - 60 * 60 * 1000);
  if (matchesWall(earlier, ymd, hm, timeZone)) return earlier;
  return candidate;
}

export function localInputToUtcIso(
  date: string,
  time: string,
  timeZone: string,
): string | null {
  const at = zonedLocalToUtc(date, time.slice(0, 5), timeZone);
  return at ? at.toISOString() : null;
}
