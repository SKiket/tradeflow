import type { SupabaseClient } from "@supabase/supabase-js";

import { notifySellerOfDeliveryIssue } from "@/lib/support/notify-seller";
import { deliverOrder } from "@/lib/orders/dispatch-order";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  aggregateTrackingStatus,
  latestDeliveredAt,
  parcelIssueLabel,
} from "@/lib/shipping/aggregate-tracking";
import { createAdminClient } from "@/lib/supabase/admin";

export interface ShippoHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

/** Shippo tracking_status.status values we recognise. */
export type ShippoTrackingStatus =
  | "PRE_TRANSIT"
  | "TRANSIT"
  | "DELIVERED"
  | "RETURNED"
  | "FAILURE"
  | "UNKNOWN";

const KNOWN_STATUSES = new Set<string>([
  "PRE_TRANSIT",
  "TRANSIT",
  "DELIVERED",
  "RETURNED",
  "FAILURE",
  "UNKNOWN",
]);

export type DeliveryIssueKind = "returned" | "failed";

export function mapShippoStatus(raw: unknown): ShippoTrackingStatus {
  const upper = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (KNOWN_STATUSES.has(upper)) return upper as ShippoTrackingStatus;
  return "UNKNOWN";
}

export function normalizeCarrierKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function deliveryIssueKind(
  status: ShippoTrackingStatus,
): DeliveryIssueKind | null {
  if (status === "RETURNED") return "returned";
  if (status === "FAILURE") return "failed";
  return null;
}

const TERMINAL_STATUSES = new Set<string>([
  ORDER_STATUS.CANCELLED,
  ORDER_STATUS.REFUNDED,
  ORDER_STATUS.EXPIRED,
]);

/** Past-dispatch statuses whose tracking_status must not be clobbered. */
const PROTECTED_TRACKING_STATUSES = new Set<string>([
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.RETURN_REQUESTED,
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURN_DECLINED,
  ORDER_STATUS.RETURNED,
  ORDER_STATUS.REFUND_PENDING,
  ORDER_STATUS.PARTIALLY_REFUNDED,
  ORDER_STATUS.CANCELLED,
  ORDER_STATUS.REFUNDED,
  ORDER_STATUS.EXPIRED,
]);

export type ShippoOrderCandidate = {
  id: string;
  status: string;
  /**
   * Latest DISPATCHED `changed_at` from history when known; otherwise the
   * order's `created_at` (never `updated_at`, which moves on tracking writes).
   */
  dispatchedAtMs: number;
  /** True when dispatchedAtMs came from a real DISPATCHED history row. */
  hasDispatchHistory: boolean;
};

type ShippoOrderRow = {
  id: string;
  order_ref: string;
  business_id: string;
  status: string;
  tracking_status: string | null;
  dispatch_tracking_number: string | null;
  dispatch_carrier: string | null;
  created_at: string | null;
};

/**
 * Prefer open (DISPATCHED) orders; among the pool, prefer real dispatch
 * history, then the most recent dispatch/created time.
 */
export function pickShippoTrackingMatch<T extends ShippoOrderCandidate>(
  matches: T[],
): T | null {
  if (!matches.length) return null;
  const open = matches.filter((row) => row.status === ORDER_STATUS.DISPATCHED);
  const pool = open.length > 0 ? open : matches;
  return (
    [...pool].sort((a, b) => {
      if (a.hasDispatchHistory !== b.hasDispatchHistory) {
        return a.hasDispatchHistory ? -1 : 1;
      }
      return b.dispatchedAtMs - a.dispatchedAtMs;
    })[0] ?? null
  );
}

/**
 * Lookup order: use open (DISPATCHED) carrier matches when any exist;
 * otherwise fall back to the broader newest-first pool.
 */
export function selectShippoCandidatePool<T>(
  openMatches: T[],
  fallbackMatches: T[],
): T[] {
  return openMatches.length > 0 ? openMatches : fallbackMatches;
}

const ORDER_LOOKUP_SELECT =
  "id, order_ref, business_id, status, tracking_status, dispatch_tracking_number, dispatch_carrier, created_at";

function filterByCarrier(
  rows: ShippoOrderRow[],
  carrierKey: string,
): ShippoOrderRow[] {
  return rows.filter((row) => {
    const stored = row.dispatch_carrier?.trim() ?? "";
    if (!stored) return false;
    return normalizeCarrierKey(stored) === carrierKey;
  });
}

function asOrderRows(rows: unknown[] | null | undefined): ShippoOrderRow[] {
  return (rows ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      id: String(row.id ?? ""),
      order_ref: String(row.order_ref ?? ""),
      business_id: String(row.business_id ?? ""),
      status: String(row.status ?? ""),
      tracking_status:
        typeof row.tracking_status === "string" ? row.tracking_status : null,
      dispatch_tracking_number:
        typeof row.dispatch_tracking_number === "string"
          ? row.dispatch_tracking_number
          : null,
      dispatch_carrier:
        typeof row.dispatch_carrier === "string" ? row.dispatch_carrier : null,
      created_at: typeof row.created_at === "string" ? row.created_at : null,
    };
  });
}

/**
 * Only DISPATCHED orders accept arbitrary tracking writes.
 * DELIVERED orders may refresh tracking_status when the event is also DELIVERED.
 */
export function canWriteShippoTrackingStatus(
  orderStatus: string,
  incoming: ShippoTrackingStatus,
): boolean {
  if (orderStatus === ORDER_STATUS.DISPATCHED) return true;
  if (
    orderStatus === ORDER_STATUS.DELIVERED &&
    incoming === "DELIVERED"
  ) {
    return true;
  }
  return false;
}

/**
 * Processes a verified Shippo webhook body.
 * Only track_updated is handled; unknown events are acknowledged.
 */
export async function handleShippoEvent(
  rawBody: string,
): Promise<ShippoHandlerResult> {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return { status: 200, body: { ok: true, handled: false, reason: "invalid_json" } };
  }

  const event = typeof parsed.event === "string" ? parsed.event : "";
  if (event !== "track_updated") {
    console.info("[shippo-webhook] Unhandled event type", { type: event || null });
    return {
      status: 200,
      body: { ok: true, handled: false, type: event || null },
    };
  }

  const data =
    parsed.data && typeof parsed.data === "object"
      ? (parsed.data as Record<string, unknown>)
      : parsed;

  const trackingNumber =
    typeof data.tracking_number === "string"
      ? data.tracking_number.trim()
      : "";
  const carrierRaw =
    typeof data.carrier === "string" ? data.carrier.trim() : "";

  const trackingStatusObj =
    data.tracking_status && typeof data.tracking_status === "object"
      ? (data.tracking_status as Record<string, unknown>)
      : null;
  const mapped = mapShippoStatus(trackingStatusObj?.status);
  const statusDateRaw =
    typeof trackingStatusObj?.status_date === "string"
      ? trackingStatusObj.status_date
      : null;
  const statusDate = statusDateRaw ? new Date(statusDateRaw) : null;
  const deliveredAt =
    statusDate && !Number.isNaN(statusDate.getTime()) ? statusDate : new Date();

  if (!trackingNumber || !carrierRaw) {
    console.info("[shippo-webhook] track_updated missing tracking_number/carrier");
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "missing_tracking" },
    };
  }

  const admin = createAdminClient();
  const carrierKey = normalizeCarrierKey(carrierRaw);

  const shipmentApplied = await tryApplyShipmentTracking({
    admin,
    trackingNumber,
    carrierKey,
    mapped,
    deliveredAt,
  });
  if (shipmentApplied) {
    return shipmentApplied;
  }

  // 1) Open orders first — so a shared test tracking number cannot bury the live one.
  const { data: openCandidates, error: openError } = await admin
    .from("orders")
    .select(ORDER_LOOKUP_SELECT)
    .eq("dispatch_tracking_number", trackingNumber)
    .eq("status", ORDER_STATUS.DISPATCHED)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(20);

  if (openError) {
    console.error("[shippo-webhook] open order lookup failed", {
      message: openError.message,
    });
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "lookup_error" },
    };
  }

  const openMatches = filterByCarrier(asOrderRows(openCandidates), carrierKey);

  let fallbackMatches: ShippoOrderRow[] = [];
  // 2) Fallback only when no open carrier match — newest first, same limit.
  if (openMatches.length === 0) {
    const { data: fallbackCandidates, error: fallbackError } = await admin
      .from("orders")
      .select(ORDER_LOOKUP_SELECT)
      .eq("dispatch_tracking_number", trackingNumber)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(20);

    if (fallbackError) {
      console.error("[shippo-webhook] fallback order lookup failed", {
        message: fallbackError.message,
      });
      return {
        status: 200,
        body: { ok: true, handled: false, reason: "lookup_error" },
      };
    }

    fallbackMatches = filterByCarrier(
      asOrderRows(fallbackCandidates),
      carrierKey,
    );
  }

  const matches = selectShippoCandidatePool(openMatches, fallbackMatches);

  if (matches.length === 0) {
    // No information leak — acknowledge without revealing whether the number exists.
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "order_not_found" },
    };
  }

  if (matches.length > 1) {
    console.warn("[shippo-webhook] multiple orders matched tracking+carrier", {
      count: matches.length,
    });
  }

  const matchIds = matches.map((row) => row.id);
  const dispatchTimes = new Map<string, number>();
  const { data: dispatchHistory, error: historyError } = await admin
    .from("order_status_history")
    .select("order_id, changed_at")
    .in("order_id", matchIds)
    .eq("to_status", ORDER_STATUS.DISPATCHED);
  if (historyError) {
    console.warn("[shippo-webhook] dispatch history lookup failed", {
      message: historyError.message,
    });
  }
  for (const row of dispatchHistory ?? []) {
    const orderId = row.order_id as string;
    const at = new Date(row.changed_at as string).getTime();
    if (!Number.isFinite(at)) continue;
    const prev = dispatchTimes.get(orderId) ?? 0;
    if (at >= prev) dispatchTimes.set(orderId, at);
  }

  const enriched: Array<ShippoOrderRow & ShippoOrderCandidate> = matches.map(
    (row) => {
      const historyAt = dispatchTimes.get(row.id);
      const createdAt = row.created_at
        ? new Date(row.created_at).getTime()
        : 0;
      const hasDispatchHistory = historyAt != null;
      return {
        ...row,
        hasDispatchHistory,
        dispatchedAtMs: hasDispatchHistory ? historyAt : createdAt,
      };
    },
  );

  const order = pickShippoTrackingMatch(enriched);
  if (!order) {
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "order_not_found" },
    };
  }

  const applied = await applyShippoTrackingStatus({
    admin,
    order: {
      id: order.id,
      order_ref: order.order_ref,
      business_id: order.business_id,
      status: order.status,
      tracking_status: order.tracking_status,
    },
    mapped,
    deliveredAt,
  });

  return {
    status: 200,
    body: {
      ok: true,
      handled: applied.handled,
      action: applied.action,
      ...(applied.status ? { status: applied.status } : {}),
      ...(applied.reason ? { reason: applied.reason } : {}),
      orderId: applied.orderId,
    },
  };
}

export type ApplyShippoTrackingOrder = {
  id: string;
  order_ref: string;
  business_id: string;
  status: string;
  tracking_status: string | null;
};

export type ApplyShippoTrackingResult = {
  handled: boolean;
  action: string;
  orderId: string;
  status?: string;
  reason?: string;
};

/**
 * Store tracking_status and apply side-effects (deliver / failure alert).
 * Shared by the track_updated webhook and the Shippo backup poll cron.
 */
export async function applyShippoTrackingStatus(params: {
  admin: SupabaseClient;
  order: ApplyShippoTrackingOrder;
  mapped: ShippoTrackingStatus;
  deliveredAt?: Date;
  /** Shipment path alerts per parcel; skip the order-level seller alert. */
  skipIssueAlert?: boolean;
}): Promise<ApplyShippoTrackingResult> {
  const { admin, order, mapped } = params;
  const previousTracking = order.tracking_status;
  const nowIso = new Date().toISOString();
  const orderStatus = order.status;
  const deliveredAt = params.deliveredAt ?? new Date();

  if (!canWriteShippoTrackingStatus(orderStatus, mapped)) {
    if (TERMINAL_STATUSES.has(orderStatus)) {
      return {
        handled: true,
        action: "ignored_terminal",
        orderId: order.id,
        status: orderStatus,
      };
    }
    if (PROTECTED_TRACKING_STATUSES.has(orderStatus)) {
      return {
        handled: true,
        action: "already_delivered",
        orderId: order.id,
      };
    }
    return {
      handled: true,
      action: "noop",
      orderId: order.id,
    };
  }

  const { error: trackingUpdateError } = await admin
    .from("orders")
    .update({
      tracking_status: mapped,
      tracking_updated_at: nowIso,
    })
    .eq("id", order.id)
    .eq("business_id", order.business_id);

  if (trackingUpdateError) {
    console.error("[shippo-tracking] tracking_status update failed", {
      orderId: order.id,
      message: trackingUpdateError.message,
    });
    return {
      handled: false,
      action: "tracking_update_failed",
      reason: "tracking_update_failed",
      orderId: order.id,
    };
  }

  if (mapped === "PRE_TRANSIT" || mapped === "TRANSIT" || mapped === "UNKNOWN") {
    return {
      handled: true,
      action: "tracking_stored",
      status: mapped,
      orderId: order.id,
    };
  }

  if (mapped === "DELIVERED") {
    if (TERMINAL_STATUSES.has(orderStatus)) {
      return {
        handled: true,
        action: "ignored_terminal",
        orderId: order.id,
        status: orderStatus,
      };
    }

    // Never move backwards: already past DISPATCHED (e.g. DELIVERED+) → no-op notify.
    if (PROTECTED_TRACKING_STATUSES.has(orderStatus)) {
      return {
        handled: true,
        action: "already_delivered",
        orderId: order.id,
      };
    }

    const outcome = await deliverOrder(admin, order.id, {
      deliveredAt,
    });

    return {
      handled: true,
      action: outcome.action,
      orderId: order.id,
    };
  }

  // RETURNED / FAILURE — do not change order status; alert seller once.
  const issue = deliveryIssueKind(mapped);
  if (issue) {
    const alreadyAlerted =
      previousTracking === "RETURNED" || previousTracking === "FAILURE";

    if (
      !params.skipIssueAlert &&
      !alreadyAlerted &&
      !TERMINAL_STATUSES.has(orderStatus)
    ) {
      await notifySellerOfDeliveryIssue({
        businessId: order.business_id,
        orderRef: order.order_ref,
        issue,
        supabase: admin,
      });
    }

    return {
      handled: true,
      action: alreadyAlerted ? "issue_already_alerted" : "delivery_issue",
      status: mapped,
      orderId: order.id,
    };
  }

  return {
    handled: true,
    action: "noop",
    orderId: order.id,
  };
}

type ShipmentTrackingRow = {
  id: string;
  order_id: string;
  business_id: string;
  parcel_index: number;
  carrier: string;
  tracking_number: string;
  tracking_status: string | null;
};

function asShipmentRows(rows: unknown[] | null | undefined): ShipmentTrackingRow[] {
  return (rows ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      id: String(row.id ?? ""),
      order_id: String(row.order_id ?? ""),
      business_id: String(row.business_id ?? ""),
      parcel_index: Number(row.parcel_index ?? 0),
      carrier: typeof row.carrier === "string" ? row.carrier : "",
      tracking_number:
        typeof row.tracking_number === "string" ? row.tracking_number : "",
      tracking_status:
        typeof row.tracking_status === "string" ? row.tracking_status : null,
    };
  });
}

async function loadDispatchTimes(
  admin: SupabaseClient,
  orderIds: string[],
): Promise<Map<string, number>> {
  const dispatchTimes = new Map<string, number>();
  if (!orderIds.length) return dispatchTimes;
  const { data: dispatchHistory, error: historyError } = await admin
    .from("order_status_history")
    .select("order_id, changed_at")
    .in("order_id", orderIds)
    .eq("to_status", ORDER_STATUS.DISPATCHED);
  if (historyError) {
    console.warn("[shippo-webhook] dispatch history lookup failed", {
      message: historyError.message,
    });
  }
  for (const row of dispatchHistory ?? []) {
    const orderId = row.order_id as string;
    const at = new Date(row.changed_at as string).getTime();
    if (!Number.isFinite(at)) continue;
    const prev = dispatchTimes.get(orderId) ?? 0;
    if (at >= prev) dispatchTimes.set(orderId, at);
  }
  return dispatchTimes;
}

function enrichOrderCandidates(
  matches: ShippoOrderRow[],
  dispatchTimes: Map<string, number>,
): Array<ShippoOrderRow & ShippoOrderCandidate> {
  return matches.map((row) => {
    const historyAt = dispatchTimes.get(row.id);
    const createdAt = row.created_at ? new Date(row.created_at).getTime() : 0;
    const hasDispatchHistory = historyAt != null;
    return {
      ...row,
      hasDispatchHistory,
      dispatchedAtMs: hasDispatchHistory ? historyAt : createdAt,
    };
  });
}

/**
 * Update matching shipment rows, aggregate, then apply the order-level status.
 * Shared by the track_updated webhook and the Shippo backup poll cron.
 */
export async function applyOrderShipmentsTracking(params: {
  admin: SupabaseClient;
  order: ApplyShippoTrackingOrder;
  matchingShipments: Array<{
    id: string;
    parcel_index: number;
    tracking_status: string | null;
  }>;
  mapped: ShippoTrackingStatus;
  deliveredAt: Date;
}): Promise<ApplyShippoTrackingResult> {
  const { admin, mapped, deliveredAt } = params;
  const nowIso = new Date().toISOString();
  const deliveredIso = deliveredAt.toISOString();

  if (params.matchingShipments.length) {
    const patch: Record<string, unknown> = {
      tracking_status: mapped,
      tracking_updated_at: nowIso,
    };
    if (mapped === "DELIVERED") {
      patch.delivered_at = deliveredIso;
    }
    const { error: shipmentUpdateError } = await admin
      .from("order_shipments")
      .update(patch)
      .in(
        "id",
        params.matchingShipments.map((row) => row.id),
      )
      .eq("order_id", params.order.id);
    if (shipmentUpdateError) {
      console.error("[shippo-tracking] shipment update failed", {
        orderId: params.order.id,
        message: shipmentUpdateError.message,
      });
      return {
        handled: false,
        action: "tracking_update_failed",
        reason: "tracking_update_failed",
        orderId: params.order.id,
      };
    }
  }

  const { data: allRows, error: allError } = await admin
    .from("order_shipments")
    .select("id, parcel_index, tracking_status, delivered_at")
    .eq("order_id", params.order.id)
    .order("parcel_index", { ascending: true });
  if (allError) {
    console.error("[shippo-tracking] shipment reload failed", {
      orderId: params.order.id,
      message: allError.message,
    });
    return {
      handled: false,
      action: "tracking_update_failed",
      reason: "tracking_update_failed",
      orderId: params.order.id,
    };
  }

  const shipments = allRows ?? [];
  const statuses = shipments.map((row) =>
    mapShippoStatus(row.tracking_status),
  );
  const aggregate = aggregateTrackingStatus(statuses);
  const latest = latestDeliveredAt(
    shipments.map((row) =>
      typeof row.delivered_at === "string" ? row.delivered_at : null,
    ),
  );

  const issue = deliveryIssueKind(mapped);
  if (issue && !TERMINAL_STATUSES.has(params.order.status)) {
    const total = Math.max(shipments.length, 1);
    for (const shipment of params.matchingShipments) {
      const previous = shipment.tracking_status;
      const alreadyAlerted =
        previous === "RETURNED" || previous === "FAILURE";
      if (alreadyAlerted) continue;
      await notifySellerOfDeliveryIssue({
        businessId: params.order.business_id,
        orderRef: params.order.order_ref,
        issue,
        supabase: admin,
        parcelLabel: parcelIssueLabel(shipment.parcel_index, total),
      });
    }
  }

  const { data: fresh } = await admin
    .from("orders")
    .select("id, order_ref, business_id, status, tracking_status")
    .eq("id", params.order.id)
    .maybeSingle();

  return applyShippoTrackingStatus({
    admin,
    order: {
      id: params.order.id,
      order_ref: (fresh?.order_ref as string | undefined) ?? params.order.order_ref,
      business_id:
        (fresh?.business_id as string | undefined) ?? params.order.business_id,
      status: (fresh?.status as string | undefined) ?? params.order.status,
      tracking_status:
        typeof fresh?.tracking_status === "string"
          ? fresh.tracking_status
          : params.order.tracking_status,
    },
    mapped: aggregate,
    deliveredAt: latest ?? deliveredAt,
    skipIssueAlert: true,
  });
}

/**
 * Shipment-first lookup. Returns null when no shipment row matches, so the
 * existing order-level lookup can run for manual / older orders.
 */
async function tryApplyShipmentTracking(params: {
  admin: SupabaseClient;
  trackingNumber: string;
  carrierKey: string;
  mapped: ShippoTrackingStatus;
  deliveredAt: Date;
}): Promise<ShippoHandlerResult | null> {
  const { admin, trackingNumber, carrierKey, mapped, deliveredAt } = params;

  const { data: shipmentRows, error: shipmentError } = await admin
    .from("order_shipments")
    .select(
      "id, order_id, business_id, parcel_index, carrier, tracking_number, tracking_status",
    )
    .eq("tracking_number", trackingNumber)
    .limit(40);

  if (shipmentError) {
    console.warn("[shippo-webhook] shipment lookup skipped", {
      message: shipmentError.message,
    });
    return null;
  }

  const carrierShipments = asShipmentRows(shipmentRows).filter((row) => {
    if (!row.id || !row.order_id) return false;
    const stored = row.carrier.trim();
    if (!stored) return false;
    return normalizeCarrierKey(stored) === carrierKey;
  });
  if (carrierShipments.length === 0) return null;

  const orderIds = [...new Set(carrierShipments.map((row) => row.order_id))];
  const { data: orderRows, error: orderError } = await admin
    .from("orders")
    .select(ORDER_LOOKUP_SELECT)
    .in("id", orderIds)
    .is("deleted_at", null);
  if (orderError) {
    console.error("[shippo-webhook] shipment order lookup failed", {
      message: orderError.message,
    });
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "lookup_error" },
    };
  }

  const orders = asOrderRows(orderRows);
  const orderById = new Map(orders.map((row) => [row.id, row]));
  const matchedOrders = orders.filter((order) =>
    carrierShipments.some((ship) => ship.order_id === order.id),
  );
  const openMatches = matchedOrders.filter(
    (row) => row.status === ORDER_STATUS.DISPATCHED,
  );
  const pool = selectShippoCandidatePool(openMatches, matchedOrders);
  if (pool.length === 0) {
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "order_not_found" },
    };
  }

  if (pool.length > 1) {
    console.warn("[shippo-webhook] multiple shipment orders matched tracking+carrier", {
      count: pool.length,
    });
  }

  const dispatchTimes = await loadDispatchTimes(
    admin,
    pool.map((row) => row.id),
  );
  const order = pickShippoTrackingMatch(
    enrichOrderCandidates(pool, dispatchTimes),
  );
  if (!order || !orderById.has(order.id)) {
    return {
      status: 200,
      body: { ok: true, handled: false, reason: "order_not_found" },
    };
  }

  const matchingShipments = carrierShipments.filter(
    (row) => row.order_id === order.id,
  );
  const applied = await applyOrderShipmentsTracking({
    admin,
    order: {
      id: order.id,
      order_ref: order.order_ref,
      business_id: order.business_id,
      status: order.status,
      tracking_status: order.tracking_status,
    },
    matchingShipments,
    mapped,
    deliveredAt,
  });

  return {
    status: 200,
    body: {
      ok: true,
      handled: applied.handled,
      action: applied.action,
      ...(applied.status ? { status: applied.status } : {}),
      ...(applied.reason ? { reason: applied.reason } : {}),
      orderId: applied.orderId,
    },
  };
}
