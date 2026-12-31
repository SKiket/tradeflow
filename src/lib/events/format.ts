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

export function maskPhone(phone: string | null | undefined): string {
  const value = (phone ?? "").trim();
  if (value.length < 6) return value || "—";
  return `${value.slice(0, 4)}****${value.slice(-3)}`;
}

export function ticketRefParam(value: unknown): string {
  const ref = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^TK-[0-9A-F]{8}$/.test(ref) ? ref : "";
}
