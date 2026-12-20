import type { SupabaseClient } from "@supabase/supabase-js";

import {
  isShippoPlaceholderTrackingNumber,
  toShippoCarrierToken,
} from "@/lib/shippo/carrier-token";
import { getTrackingStatus } from "@/lib/shippo/client";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  applyOrderShipmentsTracking,
  applyShippoTrackingStatus,
  mapShippoStatus,
  normalizeCarrierKey,
} from "@/lib/webhooks/handlers/shippo";

const POLL_LIMIT = 50;
const CANDIDATE_FETCH_LIMIT = 200;
const STALE_TRACKING_MS = 6 * 60 * 60 * 1000;
const MIN_DISPATCH_AGE_MS = 24 * 60 * 60 * 1000;

export type ShippoTrackingFetcher = (
  carrierToken: string,
  trackingNumber: string,
) => Promise<{ status: string; statusDate: string | null }>;

export type ShippoPollOrderResult = {
  orderId: string;
  action: string;
  error?: string;
};

export type ShippoPollResult = {
  considered: number;
  polled: number;
  skipped: number;
  results: ShippoPollOrderResult[];
  errors: string[];
};

type PollOrderRow = {
  id: string;
  order_ref: string;
  business_id: string;
  status: string;
  tracking_status: string | null;
  tracking_updated_at: string | null;
  dispatch_tracking_number: string;
  dispatch_carrier: string;
  created_at: string | null;
};

type PollShipmentRow = {
  id: string;
  order_id: string;
  business_id: string;
  parcel_index: number;
  carrier: string;
  tracking_number: string;
  tracking_status: string | null;
  tracking_updated_at: string | null;
};

/**
 * Re-check stuck DISPATCHED orders via Shippo Track API and apply status
 * through the same path as the track_updated webhook.
 *
 * First pass: per-parcel order_shipments. Second pass: legacy orders with
 * no shipment rows. The per-run limit is shared across both passes.
 */
export async function runShippoTrackingPoll(
  supabase: SupabaseClient,
  options?: {
    fetchTracking?: ShippoTrackingFetcher;
    /** Allow all-zero Shippo test tracking numbers (verify harness only). */
    allowTestTrackingNumbers?: boolean;
    /** Restrict candidates to one shop (verify harness only). */
    businessId?: string;
    now?: Date;
    limit?: number;
  },
): Promise<ShippoPollResult> {
  const now = options?.now ?? new Date();
  const limit = Math.min(
    Math.max(1, options?.limit ?? POLL_LIMIT),
    POLL_LIMIT,
  );
  const fetchTracking = options?.fetchTracking ?? defaultFetchTracking;
  const allowTest = options?.allowTestTrackingNumbers === true;

  const staleBeforeIso = new Date(now.getTime() - STALE_TRACKING_MS).toISOString();
  const minDispatchAtMs = now.getTime() - MIN_DISPATCH_AGE_MS;

  const results: ShippoPollOrderResult[] = [];
  const errors: string[] = [];
  let considered = 0;
  let skipped = 0;
  let remaining = limit;

  const shipmentPass = await pollShipmentCandidates({
    supabase,
    businessId: options?.businessId,
    staleBeforeIso,
    minDispatchAtMs,
    allowTest,
    remaining,
    fetchTracking,
    results,
    errors,
  });
  considered += shipmentPass.considered;
  skipped += shipmentPass.skipped;
  remaining -= shipmentPass.polled;

  if (remaining > 0) {
    const orderPass = await pollLegacyOrderCandidates({
      supabase,
      businessId: options?.businessId,
      staleBeforeIso,
      minDispatchAtMs,
      allowTest,
      remaining,
      fetchTracking,
      results,
      errors,
    });
    considered += orderPass.considered;
    skipped += orderPass.skipped;
    remaining -= orderPass.polled;
  }

  return {
    considered,
    polled: limit - remaining,
    skipped,
    results,
    errors,
  };
}

async function loadDispatchTimes(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<Map<string, number>> {
  const dispatchTimes = new Map<string, number>();
  if (!orderIds.length) return dispatchTimes;
  const { data: history, error: historyError } = await supabase
    .from("order_status_history")
    .select("order_id, changed_at")
    .in("order_id", orderIds)
    .eq("to_status", ORDER_STATUS.DISPATCHED);
  if (historyError) {
    console.warn("[shippo-poll] dispatch history lookup failed", {
      message: historyError.message,
    });
  }
  for (const row of history ?? []) {
    const orderId = row.order_id as string;
    const at = new Date(row.changed_at as string).getTime();
    if (!Number.isFinite(at)) continue;
    const prev = dispatchTimes.get(orderId) ?? 0;
    if (at >= prev) dispatchTimes.set(orderId, at);
  }
  return dispatchTimes;
}

function dispatchedAtMs(
  orderId: string,
  createdAt: string | null,
  dispatchTimes: Map<string, number>,
): number {
  const historyAt = dispatchTimes.get(orderId);
  const created = createdAt ? new Date(createdAt).getTime() : 0;
  return historyAt != null && Number.isFinite(historyAt) ? historyAt : created;
}

async function pollShipmentCandidates(params: {
  supabase: SupabaseClient;
  businessId?: string;
  staleBeforeIso: string;
  minDispatchAtMs: number;
  allowTest: boolean;
  remaining: number;
  fetchTracking: ShippoTrackingFetcher;
  results: ShippoPollOrderResult[];
  errors: string[];
}): Promise<{ considered: number; skipped: number; polled: number }> {
  let query = params.supabase
    .from("order_shipments")
    .select(
      "id, order_id, business_id, parcel_index, carrier, tracking_number, tracking_status, tracking_updated_at, delivered_at",
    )
    .is("delivered_at", null)
    .or(
      `tracking_updated_at.is.null,tracking_updated_at.lt.${params.staleBeforeIso}`,
    )
    .order("created_at", { ascending: true })
    .limit(CANDIDATE_FETCH_LIMIT);

  if (params.businessId) {
    query = query.eq("business_id", params.businessId);
  }

  const { data: rows, error } = await query;
  if (error) {
    console.warn("[shippo-poll] shipment candidate lookup skipped", {
      message: error.message,
    });
    return { considered: 0, skipped: 0, polled: 0 };
  }

  const shipments: PollShipmentRow[] = (rows ?? [])
    .map((raw) => {
      const row = raw as Record<string, unknown>;
      const trackingNumber =
        typeof row.tracking_number === "string"
          ? row.tracking_number.trim()
          : "";
      const carrier =
        typeof row.carrier === "string" ? row.carrier.trim() : "";
      if (!trackingNumber || !carrier) return null;
      return {
        id: String(row.id ?? ""),
        order_id: String(row.order_id ?? ""),
        business_id: String(row.business_id ?? ""),
        parcel_index: Number(row.parcel_index ?? 0),
        carrier,
        tracking_number: trackingNumber,
        tracking_status:
          typeof row.tracking_status === "string" ? row.tracking_status : null,
        tracking_updated_at:
          typeof row.tracking_updated_at === "string"
            ? row.tracking_updated_at
            : null,
      } satisfies PollShipmentRow;
    })
    .filter((row): row is PollShipmentRow => Boolean(row?.id && row.order_id));

  if (!shipments.length) {
    return { considered: 0, skipped: 0, polled: 0 };
  }

  const orderIds = [...new Set(shipments.map((row) => row.order_id))];
  const { data: orderRows, error: orderError } = await params.supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, status, tracking_status, tracking_updated_at, dispatch_tracking_number, dispatch_carrier, created_at",
    )
    .in("id", orderIds)
    .eq("status", ORDER_STATUS.DISPATCHED)
    .is("deleted_at", null);
  if (orderError) {
    throw new Error(`shippo-poll shipment order lookup failed: ${orderError.message}`);
  }

  const orders = new Map<string, PollOrderRow>();
  for (const raw of orderRows ?? []) {
    const row = raw as Record<string, unknown>;
    const trackingNumber =
      typeof row.dispatch_tracking_number === "string"
        ? row.dispatch_tracking_number.trim()
        : "";
    const carrier =
      typeof row.dispatch_carrier === "string"
        ? row.dispatch_carrier.trim()
        : "";
    orders.set(String(row.id ?? ""), {
      id: String(row.id ?? ""),
      order_ref: String(row.order_ref ?? ""),
      business_id: String(row.business_id ?? ""),
      status: String(row.status ?? ""),
      tracking_status:
        typeof row.tracking_status === "string" ? row.tracking_status : null,
      tracking_updated_at:
        typeof row.tracking_updated_at === "string"
          ? row.tracking_updated_at
          : null,
      dispatch_tracking_number: trackingNumber,
      dispatch_carrier: carrier,
      created_at: typeof row.created_at === "string" ? row.created_at : null,
    });
  }

  const dispatchTimes = await loadDispatchTimes(params.supabase, [
    ...orders.keys(),
  ]);

  const eligible: Array<{ shipment: PollShipmentRow; order: PollOrderRow }> = [];
  let skipped = 0;
  for (const shipment of shipments) {
    const order = orders.get(shipment.order_id);
    if (!order) {
      skipped += 1;
      continue;
    }
    const age = dispatchedAtMs(order.id, order.created_at, dispatchTimes);
    if (!Number.isFinite(age) || age > params.minDispatchAtMs) {
      skipped += 1;
      continue;
    }
    if (
      !params.allowTest &&
      isShippoPlaceholderTrackingNumber(shipment.tracking_number)
    ) {
      skipped += 1;
      continue;
    }
    eligible.push({ shipment, order });
    if (eligible.length >= params.remaining) break;
  }

  let polled = 0;
  for (const { shipment, order } of eligible) {
    polled += 1;
    try {
      let carrierToken: string;
      try {
        carrierToken = toShippoCarrierToken(shipment.carrier);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[shippo-poll] shipment carrier token failed", {
          orderId: order.id,
          message,
        });
        params.errors.push(`${order.id}:carrier_token`);
        params.results.push({ orderId: order.id, action: "error", error: message });
        continue;
      }

      const lookup = await params.fetchTracking(
        carrierToken,
        shipment.tracking_number,
      );
      const mapped = mapShippoStatus(lookup.status);
      const statusDate = lookup.statusDate
        ? new Date(lookup.statusDate)
        : null;
      const deliveredAt =
        statusDate && !Number.isNaN(statusDate.getTime())
          ? statusDate
          : new Date();

      const { data: siblingRows } = await params.supabase
        .from("order_shipments")
        .select(
          "id, order_id, business_id, parcel_index, carrier, tracking_number, tracking_status",
        )
        .eq("order_id", order.id);
      const carrierKey = normalizeCarrierKey(shipment.carrier);
      const matching = (siblingRows ?? [])
        .map((raw) => raw as Record<string, unknown>)
        .filter((row) => {
          const tracking =
            typeof row.tracking_number === "string"
              ? row.tracking_number.trim()
              : "";
          const carrier =
            typeof row.carrier === "string" ? row.carrier.trim() : "";
          return (
            tracking === shipment.tracking_number &&
            carrier &&
            normalizeCarrierKey(carrier) === carrierKey
          );
        })
        .map((row) => ({
          id: String(row.id ?? ""),
          parcel_index: Number(row.parcel_index ?? 0),
          tracking_status:
            typeof row.tracking_status === "string"
              ? row.tracking_status
              : null,
        }));

      const applied = await applyOrderShipmentsTracking({
        admin: params.supabase,
        order: {
          id: order.id,
          order_ref: order.order_ref,
          business_id: order.business_id,
          status: order.status,
          tracking_status: order.tracking_status,
        },
        matchingShipments: matching.length
          ? matching
          : [
              {
                id: shipment.id,
                parcel_index: shipment.parcel_index,
                tracking_status: shipment.tracking_status,
              },
            ],
        mapped,
        deliveredAt,
      });

      params.results.push({ orderId: order.id, action: applied.action });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[shippo-poll] shipment failed", {
        orderId: order.id,
        message,
      });
      params.errors.push(`${order.id}:poll_failed`);
      params.results.push({ orderId: order.id, action: "error", error: message });
    }
  }

  return { considered: shipments.length, skipped, polled };
}

async function pollLegacyOrderCandidates(params: {
  supabase: SupabaseClient;
  businessId?: string;
  staleBeforeIso: string;
  minDispatchAtMs: number;
  allowTest: boolean;
  remaining: number;
  fetchTracking: ShippoTrackingFetcher;
  results: ShippoPollOrderResult[];
  errors: string[];
}): Promise<{ considered: number; skipped: number; polled: number }> {
  let query = params.supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, status, tracking_status, tracking_updated_at, dispatch_tracking_number, dispatch_carrier, created_at",
    )
    .eq("status", ORDER_STATUS.DISPATCHED)
    .is("deleted_at", null)
    .not("dispatch_tracking_number", "is", null)
    .not("dispatch_carrier", "is", null)
    .or(
      `tracking_updated_at.is.null,tracking_updated_at.lt.${params.staleBeforeIso}`,
    )
    .order("created_at", { ascending: true })
    .limit(CANDIDATE_FETCH_LIMIT);

  if (params.businessId) {
    query = query.eq("business_id", params.businessId);
  }

  const { data: rows, error } = await query;

  if (error) {
    throw new Error(`shippo-poll candidate lookup failed: ${error.message}`);
  }

  const rawCandidates = (rows ?? [])
    .map((raw) => {
      const row = raw as Record<string, unknown>;
      const trackingNumber =
        typeof row.dispatch_tracking_number === "string"
          ? row.dispatch_tracking_number.trim()
          : "";
      const carrier =
        typeof row.dispatch_carrier === "string"
          ? row.dispatch_carrier.trim()
          : "";
      if (!trackingNumber || !carrier) return null;
      return {
        id: String(row.id ?? ""),
        order_ref: String(row.order_ref ?? ""),
        business_id: String(row.business_id ?? ""),
        status: String(row.status ?? ""),
        tracking_status:
          typeof row.tracking_status === "string" ? row.tracking_status : null,
        tracking_updated_at:
          typeof row.tracking_updated_at === "string"
            ? row.tracking_updated_at
            : null,
        dispatch_tracking_number: trackingNumber,
        dispatch_carrier: carrier,
        created_at: typeof row.created_at === "string" ? row.created_at : null,
      } satisfies PollOrderRow;
    })
    .filter((row): row is PollOrderRow => Boolean(row?.id));

  const shipmentOrderIds = new Set<string>();
  if (rawCandidates.length) {
    const { data: shipmentRows, error: shipmentError } = await params.supabase
      .from("order_shipments")
      .select("order_id")
      .in(
        "order_id",
        rawCandidates.map((row) => row.id),
      );
    if (shipmentError) {
      console.warn("[shippo-poll] shipment skip lookup failed", {
        message: shipmentError.message,
      });
    }
    for (const row of shipmentRows ?? []) {
      if (typeof row.order_id === "string") shipmentOrderIds.add(row.order_id);
    }
  }

  const candidates = rawCandidates.filter(
    (row) => !shipmentOrderIds.has(row.id),
  );
  const skippedForShipments = rawCandidates.length - candidates.length;

  const dispatchTimes = await loadDispatchTimes(
    params.supabase,
    candidates.map((row) => row.id),
  );

  const eligible: PollOrderRow[] = [];
  let skipped = skippedForShipments;
  for (const row of candidates) {
    const age = dispatchedAtMs(row.id, row.created_at, dispatchTimes);
    if (!Number.isFinite(age) || age > params.minDispatchAtMs) {
      skipped += 1;
      continue;
    }
    if (
      !params.allowTest &&
      isShippoPlaceholderTrackingNumber(row.dispatch_tracking_number)
    ) {
      skipped += 1;
      continue;
    }
    eligible.push(row);
    if (eligible.length >= params.remaining) break;
  }

  let polled = 0;
  for (const row of eligible) {
    polled += 1;
    try {
      let carrierToken: string;
      try {
        carrierToken = toShippoCarrierToken(row.dispatch_carrier);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[shippo-poll] carrier token failed", {
          orderId: row.id,
          message,
        });
        params.errors.push(`${row.id}:carrier_token`);
        params.results.push({ orderId: row.id, action: "error", error: message });
        continue;
      }

      const lookup = await params.fetchTracking(
        carrierToken,
        row.dispatch_tracking_number,
      );
      const mapped = mapShippoStatus(lookup.status);
      const statusDate = lookup.statusDate
        ? new Date(lookup.statusDate)
        : null;
      const deliveredAt =
        statusDate && !Number.isNaN(statusDate.getTime())
          ? statusDate
          : new Date();

      const applied = await applyShippoTrackingStatus({
        admin: params.supabase,
        order: {
          id: row.id,
          order_ref: row.order_ref,
          business_id: row.business_id,
          status: row.status,
          tracking_status: row.tracking_status,
        },
        mapped,
        deliveredAt,
      });

      params.results.push({ orderId: row.id, action: applied.action });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[shippo-poll] order failed", {
        orderId: row.id,
        message,
      });
      params.errors.push(`${row.id}:poll_failed`);
      params.results.push({ orderId: row.id, action: "error", error: message });
    }
  }

  return { considered: rawCandidates.length, skipped, polled };
}

async function defaultFetchTracking(
  carrierToken: string,
  trackingNumber: string,
): Promise<{ status: string; statusDate: string | null }> {
  return getTrackingStatus(carrierToken, trackingNumber);
}
