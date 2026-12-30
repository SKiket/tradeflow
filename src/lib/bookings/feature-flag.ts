export const BOOKINGS_FLAG = "bookings";

export function isBookingsEnabled(flags: unknown): boolean {
  if (!flags || typeof flags !== "object" || Array.isArray(flags)) return false;
  return (flags as Record<string, unknown>)[BOOKINGS_FLAG] === true;
}

/** Merge the bookings flag into the existing JSON without dropping other keys. */
export function mergeBookingsFlag(
  flags: unknown,
  enabled: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> =
    flags && typeof flags === "object" && !Array.isArray(flags)
      ? { ...(flags as Record<string, unknown>) }
      : {};
  if (enabled) next[BOOKINGS_FLAG] = true;
  else delete next[BOOKINGS_FLAG];
  return next;
}
