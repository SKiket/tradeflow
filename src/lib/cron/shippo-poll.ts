import type { SupabaseClient } from "@supabase/supabase-js";

import {
  isShippoPlaceholderTrackingNumber,
  toShippoCarrierToken,
} from "@/lib/shippo/carrier-token";
import { getTrackingStatus } from "@/lib/shippo/client";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  applyShippoTrackingStatus,
  mapShippoStatus,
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

/**
 * Re-check stuck DISPATCHED orders via Shippo Track API and apply status
 * through the same path as the track_updated webhook.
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

  let query = supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, status, tracking_status, tracking_updated_at, dispatch_tracking_number, dispatch_carrier, created_at",
    )
    .eq("status", ORDER_STATUS.DISPATCHED)
    .is("deleted_at", null)
    .not("dispatch_tracking_number", "is", null)
    .not("dispatch_carrier", "is", null)
    .or(
      `tracking_updated_at.is.null,tracking_updated_at.lt.${staleBeforeIso}`,
    )
    .order("created_at", { ascending: true })
    .limit(CANDIDATE_FETCH_LIMIT);

  if (options?.businessId) {
    query = query.eq("business_id", options.businessId);
  }

  const { data: rows, error } = await query;

  if (error) {
    throw new Error(`shippo-poll candidate lookup failed: ${error.message}`);
  }

  const candidates = (rows ?? [])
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

  const dispatchTimes = new Map<string, number>();
  if (candidates.length) {
    const { data: history, error: historyError } = await supabase
      .from("order_status_history")
      .select("order_id, changed_at")
      .in(
        "order_id",
        candidates.map((row) => row.id),
      )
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
  }

  const eligible: PollOrderRow[] = [];
  let skipped = 0;
  for (const row of candidates) {
    const historyAt = dispatchTimes.get(row.id);
    const createdAt = row.created_at ? new Date(row.created_at).getTime() : 0;
    const dispatchedAtMs =
      historyAt != null && Number.isFinite(historyAt) ? historyAt : createdAt;
    if (!Number.isFinite(dispatchedAtMs) || dispatchedAtMs > minDispatchAtMs) {
      skipped += 1;
      continue;
    }
    if (
      !allowTest &&
      isShippoPlaceholderTrackingNumber(row.dispatch_tracking_number)
    ) {
      skipped += 1;
      continue;
    }
    eligible.push(row);
    if (eligible.length >= limit) break;
  }

  const results: ShippoPollOrderResult[] = [];
  const errors: string[] = [];

  for (const row of eligible) {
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
        errors.push(`${row.id}:carrier_token`);
        results.push({ orderId: row.id, action: "error", error: message });
        continue;
      }

      const lookup = await fetchTracking(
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
        admin: supabase,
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

      results.push({ orderId: row.id, action: applied.action });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[shippo-poll] order failed", {
        orderId: row.id,
        message,
      });
      errors.push(`${row.id}:poll_failed`);
      results.push({ orderId: row.id, action: "error", error: message });
    }
  }

  return {
    considered: candidates.length,
    polled: eligible.length,
    skipped,
    results,
    errors,
  };
}

async function defaultFetchTracking(
  carrierToken: string,
  trackingNumber: string,
): Promise<{ status: string; statusDate: string | null }> {
  return getTrackingStatus(carrierToken, trackingNumber);
}
