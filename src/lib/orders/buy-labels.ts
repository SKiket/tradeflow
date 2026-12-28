import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buyOrderLabels,
  type BuyOrderLabelsDeps,
  type BuyOrderLabelsResult,
  type RateChoice,
} from "@/lib/orders/buy-order-labels";
import {
  isSkipBuyReason,
  sellerLabelFailure,
  type LabelLang,
} from "@/lib/orders/label-copy";
import { ORDER_STATUS } from "@/lib/orders/status";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export const BUY_ALL_CAP = 25;

export type SellerParcel = {
  parcelIndex: number;
  carrier: string;
  trackingNumber: string;
  labelUrl: string | null;
  qrCodeUrl: string | null;
};

export type SellerBuyResult = {
  orderId: string;
  ok: boolean;
  bought: number;
  total: number;
  reason?: string;
  message?: string;
  retry?: boolean;
  manualDispatch?: boolean;
  skipped?: boolean;
  parcels?: SellerParcel[];
};

export type BuyAllLabelsResult = {
  ok: true;
  results: SellerBuyResult[];
  totals: { bought: number; failed: number; skipped: number };
  boughtOrderIds: string[];
};

function toSellerParcels(
  result: Extract<BuyOrderLabelsResult, { ok: true }>,
): SellerParcel[] {
  return result.shipments.map((row) => ({
    parcelIndex: row.parcel_index,
    carrier: row.carrier,
    trackingNumber: row.tracking_number,
    labelUrl: row.label_url,
    qrCodeUrl: row.qr_code_url,
  }));
}

export function toSellerBuyResult(
  orderId: string,
  result: BuyOrderLabelsResult,
  lang: LabelLang,
): SellerBuyResult {
  if (result.ok) {
    return {
      orderId,
      ok: true,
      bought: result.shipments.length,
      total: result.shipments.length,
      parcels: toSellerParcels(result),
    };
  }
  const mapped = sellerLabelFailure({
    reason: result.reason,
    bought: result.bought,
    total: result.total,
    lang,
  });
  return {
    orderId,
    ok: false,
    bought: result.bought,
    total: result.total,
    reason: mapped.message,
    message: mapped.message,
    retry: mapped.retry,
    manualDispatch: mapped.manualDispatch,
    skipped: result.bought === 0 && isSkipBuyReason(result.reason),
  };
}

function skipSellerResult(
  orderId: string,
  reason: string,
  lang: LabelLang,
): SellerBuyResult {
  const mapped = sellerLabelFailure({
    reason,
    bought: 0,
    total: 0,
    lang,
  });
  return {
    orderId,
    ok: false,
    bought: 0,
    total: 0,
    reason: mapped.message,
    message: mapped.message,
    skipped: true,
  };
}

async function loadOrderGate(
  supabase: SupabaseClient,
  orderId: string,
): Promise<
  | { ok: true; status: string }
  | { ok: false }
> {
  const { data, error } = await supabase
    .from("orders")
    .select("id, status")
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !data) return { ok: false };
  return { ok: true, status: String(data.status ?? "") };
}

export async function buyLabelsForOrder(params: {
  supabase: SupabaseClient;
  orderId: string;
  lang: LabelLang;
  rateChoices?: RateChoice[];
  confirmExtraPence?: number;
  deps?: BuyOrderLabelsDeps;
}): Promise<SellerBuyResult> {
  const result = await buyOrderLabels({
    supabase: params.supabase,
    orderId: params.orderId,
    rateChoices: params.rateChoices,
    confirmExtraPence: params.confirmExtraPence,
    absorbPlannedOverspend: true,
    deps: params.deps,
  });
  return toSellerBuyResult(params.orderId, result, params.lang);
}

export async function listPackedReadyOrderIds(
  supabase: SupabaseClient,
): Promise<string[]> {
  const { rows, error } = await fetchAllRows<{ id: string }>((from, to) =>
    supabase
      .from("orders")
      .select("id")
      .eq("status", ORDER_STATUS.PAID)
      .eq("delivery_method", "delivery")
      .not("packed_at", "is", null)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) return [];
  return rows.map((row) => String(row.id));
}

export async function buyAllOrderLabels(params: {
  supabase: SupabaseClient;
  orderIds?: string[];
  lang: LabelLang;
  deps?: BuyOrderLabelsDeps;
  buyOne?: typeof buyOrderLabels;
}): Promise<BuyAllLabelsResult> {
  const buyOne = params.buyOne ?? buyOrderLabels;
  const requested = params.orderIds?.length
    ? params.orderIds
    : await listPackedReadyOrderIds(params.supabase);
  const processIds = requested.slice(0, BUY_ALL_CAP);
  const skippedIds = requested.slice(BUY_ALL_CAP);

  const results: SellerBuyResult[] = [];
  const boughtOrderIds: string[] = [];

  for (const orderId of processIds) {
    const gate = await loadOrderGate(params.supabase, orderId);
    if (!gate.ok) {
      results.push(skipSellerResult(orderId, "Order not found.", params.lang));
      continue;
    }
    if (
      gate.status === ORDER_STATUS.DISPATCHED ||
      gate.status === ORDER_STATUS.DELIVERED
    ) {
      results.push(
        skipSellerResult(orderId, "This order already has labels.", params.lang),
      );
      continue;
    }

    const bought = await buyOne({
      supabase: params.supabase,
      orderId,
      deps: params.deps,
    });
    const seller = toSellerBuyResult(orderId, bought, params.lang);
    results.push(seller);
    if (seller.ok) boughtOrderIds.push(orderId);
  }

  for (const orderId of skippedIds) {
    results.push(
      skipSellerResult(
        orderId,
        "This run already processed 25 orders. Try again for the rest.",
        params.lang,
      ),
    );
  }

  const bought = results.filter((row) => row.ok).length;
  const skipped = results.filter((row) => !row.ok && row.skipped).length;
  const failed = results.length - bought - skipped;

  return {
    ok: true,
    results,
    totals: { bought, failed, skipped },
    boughtOrderIds,
  };
}
