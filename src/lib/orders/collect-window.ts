import { resolveLang } from "@/lib/i18n";

export const COLLECTION_WINDOW_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const LONDON_TZ = "Europe/London";

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Ready time plus the collection window. */
export function collectByFrom(readyAt: Date | string): Date {
  return new Date(asDate(readyAt).getTime() + COLLECTION_WINDOW_DAYS * DAY_MS);
}

/**
 * Add 7 days from the later of now and the current collect-by date.
 * A missing current date is treated as now.
 */
export function extendCollectBy(
  current: Date | string | null | undefined,
  now: Date = new Date(),
): Date {
  const nowMs = now.getTime();
  const currentMs = current ? asDate(current).getTime() : nowMs;
  const base = Number.isFinite(currentMs) ? Math.max(nowMs, currentMs) : nowMs;
  return new Date(base + COLLECTION_WINDOW_DAYS * DAY_MS);
}

/** e.g. "Saturday 3 January" / "samedi 3 janvier". */
export function formatCollectBy(
  date: Date | string,
  lang: string | null | undefined = "en",
): string {
  const resolved = resolveLang(lang);
  return new Intl.DateTimeFormat(resolved === "fr" ? "fr-FR" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: LONDON_TZ,
  }).format(asDate(date));
}

export function collectByOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return Number.isNaN(new Date(trimmed).getTime()) ? null : trimmed;
}

/** Buyer/seller date is shown only when a collect-by timestamp is stored. */
export function showCollectByDate(params: {
  deliveryMethod: string | null | undefined;
  readyForCollectionAt: string | null | undefined;
  collectBy: string | null | undefined;
}): boolean {
  return (
    params.deliveryMethod === "collect" &&
    Boolean(params.readyForCollectionAt?.trim()) &&
    Boolean(collectByOrNull(params.collectBy))
  );
}
