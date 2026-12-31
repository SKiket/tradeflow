import { formatGbpPence } from "@/lib/money/gbp";
import { EVENT_TIMEZONE } from "@/lib/events/types";

export function formatEventPrice(pence: number, lang: "en" | "fr" = "en"): string {
  if (pence <= 0) return lang === "fr" ? "Gratuit" : "Free";
  return formatGbpPence(pence, lang);
}

export function formatEventDateTime(
  iso: string,
  lang: "en" | "fr" = "en",
): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-GB" : "en-GB", {
    timeZone: EVENT_TIMEZONE,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/** WhatsApp whenText: Europe/London, e.g. Sat 12 Feb 2027, 7:30 pm. */
export function formatTicketWhen(iso: string, lang: "en" | "fr" = "en"): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const parts = new Intl.DateTimeFormat(lang === "fr" ? "fr-GB" : "en-GB", {
    timeZone: EVENT_TIMEZONE,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: lang === "fr" ? "2-digit" : "numeric",
    minute: "2-digit",
    hour12: lang !== "fr",
    hourCycle: lang === "fr" ? "h23" : "h12",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const weekday = get("weekday").replace(/\.$/, lang === "fr" ? "." : "");
  const day = get("day");
  const month = get("month");
  const year = get("year");
  const hour = get("hour");
  const minute = get("minute");
  if (lang === "fr") {
    return `${weekday} ${day} ${month} ${year}, ${hour}:${minute}`;
  }
  const period = (get("dayPeriod") || "").toLowerCase();
  return `${weekday.replace(/,/g, "")} ${day} ${month} ${year}, ${hour}:${minute} ${period}`.trim();
}

export function maskPhone(phone: string | null | undefined): string {
  const value = (phone ?? "").trim();
  if (value.length < 6) return value || "—";
  return `${value.slice(0, 4)}****${value.slice(-3)}`;
}

export function ticketRefParam(value: unknown): string {
  const ref = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^TK-[0-9A-F]{8}$/.test(ref) ? ref : "";
}
