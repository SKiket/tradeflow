/**
 * Step 34b-2b — summarise per-parcel Shippo tracking into one order status.
 */

import type { ShippoTrackingStatus } from "@/lib/webhooks/handlers/shippo";

function asStatus(value: ShippoTrackingStatus | null): ShippoTrackingStatus {
  return value ?? "UNKNOWN";
}

/**
 * empty → UNKNOWN
 * all DELIVERED → DELIVERED
 * any FAILURE → FAILURE; else any RETURNED → RETURNED
 * else any TRANSIT, or a mix that includes DELIVERED but not all → TRANSIT
 * else all PRE_TRANSIT → PRE_TRANSIT
 * else UNKNOWN
 *
 * Null counts as UNKNOWN for that parcel.
 */
export function aggregateTrackingStatus(
  statuses: Array<ShippoTrackingStatus | null>,
): ShippoTrackingStatus {
  if (statuses.length === 0) return "UNKNOWN";
  const mapped = statuses.map(asStatus);
  if (mapped.every((status) => status === "DELIVERED")) return "DELIVERED";
  if (mapped.some((status) => status === "FAILURE")) return "FAILURE";
  if (mapped.some((status) => status === "RETURNED")) return "RETURNED";
  if (
    mapped.some((status) => status === "TRANSIT") ||
    mapped.some((status) => status === "DELIVERED")
  ) {
    return "TRANSIT";
  }
  if (mapped.every((status) => status === "PRE_TRANSIT")) return "PRE_TRANSIT";
  return "UNKNOWN";
}

export function allParcelsDelivered(
  statuses: Array<ShippoTrackingStatus | null>,
): boolean {
  return (
    statuses.length > 0 &&
    statuses.every((status) => asStatus(status) === "DELIVERED")
  );
}

/** Latest non-null delivered_at. Null when none of the parcels have a time. */
export function latestDeliveredAt(
  dates: Array<string | Date | null | undefined>,
): Date | null {
  let latest: Date | null = null;
  for (const value of dates) {
    if (value == null) continue;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) continue;
    if (!latest || date.getTime() > latest.getTime()) latest = date;
  }
  return latest;
}

export function parcelIssueLabel(parcelIndex: number, total: number): string {
  return `parcel ${parcelIndex + 1} of ${total}`;
}
