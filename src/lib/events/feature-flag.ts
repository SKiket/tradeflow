export const EVENTS_FLAG = "events";

export function isEventsEnabled(flags: unknown): boolean {
  if (!flags || typeof flags !== "object" || Array.isArray(flags)) return false;
  return (flags as Record<string, unknown>)[EVENTS_FLAG] === true;
}

/** Merge the events flag into the existing JSON without dropping other keys. */
export function mergeEventsFlag(
  flags: unknown,
  enabled: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> =
    flags && typeof flags === "object" && !Array.isArray(flags)
      ? { ...(flags as Record<string, unknown>) }
      : {};
  if (enabled) next[EVENTS_FLAG] = true;
  else delete next[EVENTS_FLAG];
  return next;
}
