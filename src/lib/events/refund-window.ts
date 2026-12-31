/**
 * Buyer self-refund window. Exactly at the cutoff is still refundable.
 * One second after the cutoff is not. cutoffHours 0 means the buyer can never
 * refund themselves.
 */
export function refundWindow(
  startsAt: Date | string,
  cutoffHours: number,
  now: Date = new Date(),
): { refundable: boolean; deadline: Date } {
  const startMs =
    startsAt instanceof Date ? startsAt.getTime() : Date.parse(String(startsAt));
  const hours = Math.max(0, Math.trunc(Number(cutoffHours) || 0));
  const deadline = new Date(startMs - hours * 60 * 60 * 1000);
  if (!Number.isFinite(startMs) || hours === 0) {
    return { refundable: false, deadline: Number.isFinite(startMs) ? new Date(startMs) : deadline };
  }
  return {
    refundable: now.getTime() <= deadline.getTime(),
    deadline,
  };
}
