/**
 * Step 34b-2a — buy one Shippo label per packed parcel, then dispatch.
 * Fail closed: a later parcel error keeps earlier labels and leaves the order PAID.
 */
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  DELIVERY_RATES,
  NEXT_DAY_RATES,
  parseDeliveryService,
  parseSizeClass,
  type DeliveryService,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import { clearAutoLabelFailure } from "@/lib/orders/auto-label-failure";
import { dispatchOrder } from "@/lib/orders/dispatch-order";
import {
  isParcelAsPlanned,
  parcelsFromQuote,
  validateSellerParcels,
  type PackedParcelRecord,
} from "@/lib/orders/pack-order";
import { parseStoredParcels } from "@/lib/orders/parcel-packing";
import {
  extraPence,
  recoverSellerExtraLabelCost,
  sellerExtraChargeEnabled,
  type SellerExtraRecoveryDeps,
} from "@/lib/orders/seller-extra-cost";
import {
  DispatchPrepError,
  loadValidatedShipAddresses,
} from "@/lib/orders/shipping-rates";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  chooseRate,
  isWithinAllowance,
  poundsToPence,
  type CourierRateInput,
} from "@/lib/shipping/courier-rule";
import { SIZE_CLASS_CM } from "@/lib/shipping/parcel-dimensions";
import {
  ShippoClientError,
  createShipment,
  purchaseLabel,
  retrieveRate,
  retrieveShipment,
  type ShippoRate,
  type ShippoShipment,
  type ShippoTransaction,
} from "@/lib/shippo/client";
import { createAdminClient } from "@/lib/supabase/admin";

export type OrderShipmentRow = {
  id: string;
  parcel_index: number;
  size_class: string;
  weight_grams: number;
  carrier: string;
  service: string;
  label_cost_pence: number;
  tracking_number: string;
  label_url: string | null;
  qr_code_url: string | null;
  shippo_shipment_id: string | null;
  shippo_transaction_id: string | null;
};

export type BuyOrderLabelsResult =
  | { ok: true; shipments: OrderShipmentRow[]; dispatched: true }
  | {
      ok: false;
      bought: number;
      total: number;
      failedIndex: number;
      reason: string;
    };

export type BuyOrderLabelsDeps = {
  createShipment?: typeof createShipment;
  purchaseLabel?: typeof purchaseLabel;
  chooseRate?: typeof chooseRate;
  retrieveRate?: typeof retrieveRate;
  retrieveShipment?: typeof retrieveShipment;
  captureMessage?: typeof Sentry.captureMessage;
} & SellerExtraRecoveryDeps;

const OVERSPEND_ALERT_PENCE = 500;

function reportOverspend(
  detail: {
    orderId: string;
    parcelIndex: number;
    quotedPence: number;
    actualPence: number;
  },
  captureMessage: typeof Sentry.captureMessage,
) {
  console.warn("[buy-order-labels] planned parcel label over allowance", detail);
  if (detail.actualPence - detail.quotedPence > OVERSPEND_ALERT_PENCE) {
    captureMessage("Planned parcel label cost well above estimate", {
      level: "warning",
      tags: { event: "planned_parcel_overspend" },
      fingerprint: ["planned_parcel_overspend"],
      extra: detail,
    });
  }
}

export type RateChoice = { parcelIndex: number; rateObjectId: string };

/** Ties a quoted Shippo shipment to one parcel of one order. */
export function parcelShipmentTag(orderId: string, parcelIndex: number): string {
  return `jelillow:${orderId}:${parcelIndex}`;
}

export function parseRateChoices(raw: unknown): RateChoice[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) return null;
  const choices: RateChoice[] = [];
  for (const row of raw) {
    const { parcelIndex, rateObjectId } = (row ?? {}) as Record<string, unknown>;
    if (
      typeof parcelIndex !== "number" ||
      !Number.isInteger(parcelIndex) ||
      parcelIndex < 0 ||
      typeof rateObjectId !== "string" ||
      !rateObjectId.trim() ||
      choices.some((choice) => choice.parcelIndex === parcelIndex)
    ) {
      return null;
    }
    choices.push({ parcelIndex, rateObjectId: rateObjectId.trim() });
  }
  return choices;
}

const SHIPMENT_SELECT =
  "id, parcel_index, size_class, weight_grams, carrier, service, label_cost_pence, tracking_number, label_url, qr_code_url, shippo_shipment_id, shippo_transaction_id";

const CLAIM_STALE_MS = 5 * 60 * 1000;

function isMissingClaimColumn(message: string | undefined): boolean {
  return Boolean(message && /labels_claimed_at/i.test(message));
}

export async function claimOrderForLabels(
  supabase: SupabaseClient,
  orderId: string,
): Promise<"claimed" | "busy" | "skipped"> {
  const nowIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
  const { data, error } = await supabase
    .from("orders")
    .update({ labels_claimed_at: nowIso })
    .eq("id", orderId)
    .or(`labels_claimed_at.is.null,labels_claimed_at.lt."${staleIso}"`)
    .select("id")
    .maybeSingle();
  if (error) {
    if (isMissingClaimColumn(error.message)) return "skipped";
    throw new Error(error.message);
  }
  return data?.id ? "claimed" : "busy";
}

export async function releaseOrderLabelClaim(
  supabase: SupabaseClient,
  orderId: string,
): Promise<void> {
  const { error } = await supabase
    .from("orders")
    .update({ labels_claimed_at: null })
    .eq("id", orderId);
  if (error && !isMissingClaimColumn(error.message)) {
    console.warn("[buy-order-labels] could not release claim", {
      orderId,
      error: error.message,
    });
  }
}

function rateTable(service: DeliveryService) {
  return service === "next_day" ? NEXT_DAY_RATES : DELIVERY_RATES;
}

function quotedSizeAt(raw: unknown, index: number): SizeClass | null {
  if (!Array.isArray(raw) || !raw[index] || typeof raw[index] !== "object") {
    return null;
  }
  const size = (raw[index] as { size?: unknown }).size;
  if (
    size === "letter" ||
    size === "small" ||
    size === "medium" ||
    size === "large"
  ) {
    return size;
  }
  return null;
}

/**
 * Per-parcel quoted courier cost.
 * Prefer stored delivery_parcels sizes + 33a/34a-2 rate tables.
 * Fallback: split delivery_courier_cost_pence by those same size rates.
 */
export function quotedCourierCostsForParcels(params: {
  packedParcels: PackedParcelRecord[];
  quotedParcels: unknown;
  service: DeliveryService;
  orderCourierCostPence: number;
}): number[] {
  const table = rateTable(params.service);
  const quoted = parseStoredParcels(params.quotedParcels);
  const derived = params.packedParcels.map((parcel, index) => {
    const quotedSize = quotedSizeAt(params.quotedParcels, index);
    if (quotedSize) return table[quotedSize].courierCostPence;
    if (quoted?.[index]) return table[quoted[index]!.size].courierCostPence;
    return null;
  });
  if (derived.every((cost) => typeof cost === "number")) {
    return derived as number[];
  }

  const weights = params.packedParcels.map(
    (parcel) => table[parseSizeClass(parcel.size)].courierCostPence,
  );
  const weightSum = weights.reduce((sum, value) => sum + value, 0);
  const total = Math.max(0, Math.floor(params.orderCourierCostPence));
  if (weightSum <= 0 || total <= 0) {
    return params.packedParcels.map(
      (parcel, index) => derived[index] ?? table[parcel.size].courierCostPence,
    );
  }
  const costs = weights.map((weight) => Math.floor((total * weight) / weightSum));
  const used = costs.reduce((sum, value) => sum + value, 0);
  costs[costs.length - 1] = (costs[costs.length - 1] ?? 0) + (total - used);
  return costs;
}

export function mapShippoRate(rate: ShippoRate): CourierRateInput & { objectId: string } {
  return {
    objectId: rate.object_id,
    carrier: rate.provider || "Carrier",
    service: rate.servicelevel?.name?.trim() || "Service",
    amount: rate.amount,
    estimatedDays:
      typeof rate.estimated_days === "number" ? rate.estimated_days : null,
    currency: rate.currency,
  };
}

function extraForShipments(
  order: Record<string, unknown>,
  packedParcels: PackedParcelRecord[],
  shipments: OrderShipmentRow[],
): number {
  const planned = parcelsFromQuote(order.delivery_parcels);
  const quoted = quotedCourierCostsForParcels({
    packedParcels,
    quotedParcels: order.delivery_parcels,
    service: parseDeliveryService(order.delivery_service),
    orderCourierCostPence:
      typeof order.delivery_courier_cost_pence === "number"
        ? order.delivery_courier_cost_pence
        : 0,
  });
  return shipments.reduce((sum, row) => {
    const index = row.parcel_index;
    const asPlanned =
      planned?.length === packedParcels.length &&
      isParcelAsPlanned(packedParcels[index]!, planned[index]);
    return (
      sum +
      extraPence({
        asPlanned,
        labelPricePence: row.label_cost_pence,
        quotedCourierCostPence: quoted[index] ?? 0,
      })
    );
  }, 0);
}

function fail(
  bought: number,
  total: number,
  failedIndex: number,
  reason: string,
): BuyOrderLabelsResult {
  return { ok: false, bought, total, failedIndex, reason };
}

async function loadShipments(
  supabase: SupabaseClient,
  orderId: string,
): Promise<
  | { ok: true; rows: OrderShipmentRow[] }
  | { ok: false; reason: string }
> {
  const { data, error } = await supabase
    .from("order_shipments")
    .select(SHIPMENT_SELECT)
    .eq("order_id", orderId)
    .order("parcel_index", { ascending: true });
  if (error) {
    if (/order_shipments/i.test(error.message)) {
      return { ok: false, reason: "Parcel shipments are not available yet." };
    }
    return { ok: false, reason: error.message };
  }
  return { ok: true, rows: (data ?? []) as OrderShipmentRow[] };
}

type BuyOrderLabelsParams = {
  supabase: SupabaseClient;
  orderId: string;
  rateChoices?: RateChoice[];
  /** Seller-confirmed extra label cost, recomputed on the server. */
  confirmExtraPence?: number;
  /** Seller's own purchase: parcels packed as planned skip the allowance cap. */
  absorbPlannedOverspend?: boolean;
  deps?: BuyOrderLabelsDeps;
};

export async function buyOrderLabels(
  params: BuyOrderLabelsParams,
): Promise<BuyOrderLabelsResult> {
  const { data: order, error } = await params.supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, status, delivery_method, delivery_service, delivery_parcels, delivery_courier_cost_pence, packed_at, packed_parcels, shipping_address, customers(name)",
    )
    .eq("id", params.orderId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) return fail(0, 0, 0, error.message);
  if (!order) return fail(0, 0, 0, "Order not found.");

  const packedCheck = validateSellerParcels(order.packed_parcels);
  const total = packedCheck.ok ? packedCheck.parcels.length : 0;

  if (order.status === ORDER_STATUS.DISPATCHED || order.status === ORDER_STATUS.DELIVERED) {
    const existing = await loadShipments(params.supabase, params.orderId);
    if (!existing.ok) return fail(0, total, 0, existing.reason);
    if (
      packedCheck.ok &&
      params.absorbPlannedOverspend &&
      (await sellerExtraChargeEnabled(params.supabase, params.orderId))
    ) {
      await recoverSellerExtraLabelCost({
        orderId: params.orderId,
        extraPence: extraForShipments(order, packedCheck.parcels, existing.rows),
        deps: params.deps,
      });
    }
    return { ok: true, shipments: existing.rows, dispatched: true };
  }
  if (order.delivery_method === "collect") {
    return fail(0, total, 0, "Collect orders do not need shipping labels.");
  }
  if (order.delivery_method !== "delivery") {
    return fail(0, total, 0, "Only delivery orders can buy shipping labels.");
  }
  if (order.status !== ORDER_STATUS.PAID) {
    return fail(
      0,
      total,
      0,
      `Cannot buy labels for an order in status ${String(order.status ?? "unknown")}.`,
    );
  }
  if (!(typeof order.packed_at === "string" && order.packed_at.trim())) {
    return fail(0, total, 0, "This order has not been packed.");
  }
  if (!packedCheck.ok) {
    return fail(0, 0, 0, packedCheck.error);
  }

  let claimed = false;
  try {
    const claim = await claimOrderForLabels(params.supabase, params.orderId);
    if (claim === "busy") {
      return fail(0, total, 0, "already_in_progress");
    }
    claimed = claim === "claimed";
    return await buyClaimedOrderLabels(params, order, packedCheck.parcels);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return fail(0, total, 0, reason);
  } finally {
    if (claimed) {
      await releaseOrderLabelClaim(params.supabase, params.orderId);
    }
  }
}

async function buyClaimedOrderLabels(
  params: BuyOrderLabelsParams,
  order: Record<string, unknown>,
  packedParcels: PackedParcelRecord[],
): Promise<BuyOrderLabelsResult> {
  const create = params.deps?.createShipment ?? createShipment;
  const purchase = params.deps?.purchaseLabel ?? purchaseLabel;
  const pickRate = params.deps?.chooseRate ?? chooseRate;
  let addresses: Awaited<ReturnType<typeof loadValidatedShipAddresses>>;
  try {
    addresses = await loadValidatedShipAddresses(params.supabase, {
      business_id: order.business_id as string,
      shipping_address: order.shipping_address,
      customers: (order as { customers?: unknown }).customers,
    });
  } catch (err) {
    const reason =
      err instanceof DispatchPrepError || err instanceof Error
        ? err.message
        : String(err);
    return fail(0, packedParcels.length, 0, reason);
  }

  const existing = await loadShipments(params.supabase, params.orderId);
  if (!existing.ok) return fail(0, packedParcels.length, 0, existing.reason);
  const byIndex = new Map(
    existing.rows.map((row) => [row.parcel_index, row] as const),
  );
  const writer = createAdminClient();

  const service = parseDeliveryService(order.delivery_service);
  const quotedCosts = quotedCourierCostsForParcels({
    packedParcels,
    quotedParcels: order.delivery_parcels,
    service,
    orderCourierCostPence:
      typeof order.delivery_courier_cost_pence === "number"
        ? order.delivery_courier_cost_pence
        : 0,
  });

  const planned = params.absorbPlannedOverspend
    ? parcelsFromQuote(order.delivery_parcels)
    : null;
  const asPlanned = (index: number) =>
    planned?.length === packedParcels.length &&
    isParcelAsPlanned(packedParcels[index]!, planned[index]);
  const chargeSeller =
    params.rateChoices != null &&
    (await sellerExtraChargeEnabled(params.supabase, params.orderId));
  const parcelExtra = (index: number, pricePence: number) =>
    chargeSeller
      ? extraPence({
          asPlanned: asPlanned(index),
          labelPricePence: pricePence,
          quotedCourierCostPence: quotedCosts[index] ?? 0,
        })
      : 0;

  const chosenRates = new Map<
    number,
    { shipment: ShippoShipment; rate: ReturnType<typeof mapShippoRate> }
  >();
  if (params.rateChoices) {
    const getRate = params.deps?.retrieveRate ?? retrieveRate;
    const getShipment = params.deps?.retrieveShipment ?? retrieveShipment;
    const reject = (index: number, reason: string) =>
      fail(byIndex.size, packedParcels.length, index, reason);
    const outOfRange = params.rateChoices.find(
      (choice) => choice.parcelIndex >= packedParcels.length,
    );
    if (outOfRange) return reject(0, "rate_choice_invalid");
    for (let index = 0; index < packedParcels.length; index += 1) {
      if (byIndex.has(index)) continue;
      const choice = params.rateChoices.find((row) => row.parcelIndex === index);
      if (!choice) return reject(index, "rate_choice_missing");
      let rate: ShippoRate;
      let shipment: ShippoShipment;
      try {
        rate = await getRate(choice.rateObjectId);
        if (!rate.shipment) return reject(index, "rate_choice_invalid");
        shipment = await getShipment(rate.shipment);
      } catch (err) {
        if (err instanceof ShippoClientError && err.status === 404) {
          return reject(index, "rate_choice_invalid");
        }
        return reject(index, err instanceof Error ? err.message : String(err));
      }
      const parcel = packedParcels[index]!;
      const size = SIZE_CLASS_CM[parcel.size];
      const box = shipment.parcels?.[0];
      if (
        shipment.metadata !== parcelShipmentTag(params.orderId, index) ||
        !box ||
        Number(box.weight) !== parcel.weightGrams ||
        Number(box.length) !== Number(size.length) ||
        Number(box.width) !== Number(size.width) ||
        Number(box.height) !== Number(size.height)
      ) {
        return reject(index, "rate_choice_invalid");
      }
      const price = poundsToPence(rate.amount);
      if (price == null) return reject(index, "rate_choice_invalid");
      if (!isWithinAllowance(price, quotedCosts[index] ?? 0)) {
        const cheapest = asPlanned(index)
          ? chooseRate({
              rates: (shipment.rates ?? []).map(mapShippoRate),
              service,
              quotedCourierCostPence: quotedCosts[index] ?? 0,
              ignoreAllowance: true,
            })
          : null;
        if (!cheapest?.ok || cheapest.rate.objectId !== rate.object_id) {
          if (!chargeSeller || asPlanned(index)) {
            return reject(index, "rate_over_allowance");
          }
        }
      }
      chosenRates.set(index, { shipment, rate: mapShippoRate(rate) });
    }
    let extraTotal = 0;
    for (let index = 0; index < packedParcels.length; index += 1) {
      const bought = byIndex.get(index);
      const price = bought
        ? bought.label_cost_pence
        : poundsToPence(chosenRates.get(index)!.rate.amount);
      if (price != null) extraTotal += parcelExtra(index, price);
    }
    if (extraTotal > 0 && params.confirmExtraPence == null) {
      return fail(byIndex.size, packedParcels.length, 0, "extra_confirm_required");
    }
    if (
      params.confirmExtraPence != null &&
      params.confirmExtraPence !== extraTotal
    ) {
      return fail(byIndex.size, packedParcels.length, 0, "extra_confirm_mismatch");
    }
  }

  for (let index = 0; index < packedParcels.length; index += 1) {
    if (byIndex.has(index)) continue;
    const parcel = packedParcels[index]!;
    const picked = chosenRates.get(index);
    let shipment: ShippoShipment;
    try {
      shipment =
        picked?.shipment ??
        (await create({
          addressFrom: addresses.addressFrom,
          addressTo: addresses.addressTo,
          weightGrams: parcel.weightGrams,
          dimensions: SIZE_CLASS_CM[parcel.size],
        }));
    } catch (err) {
      const reason =
        err instanceof ShippoClientError || err instanceof Error
          ? err.message
          : String(err);
      return fail(byIndex.size, packedParcels.length, index, reason);
    }

    const chosen = picked
      ? ({ ok: true, rate: picked.rate } as const)
      : pickRate({
          rates: (shipment.rates ?? []).map(mapShippoRate),
          service,
          quotedCourierCostPence: quotedCosts[index] ?? 0,
          ignoreAllowance: asPlanned(index),
        });
    if (!chosen.ok) {
      return fail(byIndex.size, packedParcels.length, index, chosen.reason);
    }
    const rateId = chosen.rate.objectId?.trim();
    if (!rateId) {
      return fail(
        byIndex.size,
        packedParcels.length,
        index,
        "Shippo did not return a rate to purchase.",
      );
    }

    let transaction: ShippoTransaction;
    try {
      transaction = await purchase(rateId, {
        qrCodeRequested: true,
      });
    } catch (err) {
      const reason =
        err instanceof ShippoClientError || err instanceof Error
          ? err.message
          : String(err);
      return fail(byIndex.size, packedParcels.length, index, reason);
    }

    const trackingNumber = transaction.tracking_number?.trim() ?? "";
    const labelUrl = transaction.label_url?.trim() || null;
    if (transaction.status && transaction.status !== "SUCCESS") {
      const hint = (transaction.messages ?? [])
        .map((entry) => entry.text)
        .filter(Boolean)
        .join(" ");
      return fail(
        byIndex.size,
        packedParcels.length,
        index,
        hint || `Shippo could not purchase that label (${transaction.status}).`,
      );
    }
    if (!trackingNumber) {
      return fail(
        byIndex.size,
        packedParcels.length,
        index,
        "Shippo did not return a tracking number. The order was not dispatched.",
      );
    }

    const cost = poundsToPence(chosen.rate.amount);
    if (cost == null) {
      return fail(
        byIndex.size,
        packedParcels.length,
        index,
        "Shippo returned an unreadable label cost.",
      );
    }

    const qr =
      typeof transaction.qr_code_url === "string" && transaction.qr_code_url.trim()
        ? transaction.qr_code_url.trim()
        : null;

    const { data: inserted, error: insertError } = await writer
      .from("order_shipments")
      .insert({
        order_id: params.orderId,
        business_id: order.business_id,
        parcel_index: index,
        size_class: parcel.size,
        weight_grams: parcel.weightGrams,
        carrier: chosen.rate.carrier,
        service: chosen.rate.service || "Service",
        label_cost_pence: cost,
        tracking_number: trackingNumber,
        label_url: labelUrl,
        qr_code_url: qr,
        shippo_shipment_id: shipment.object_id ?? null,
        shippo_transaction_id: transaction.object_id ?? null,
      })
      .select(SHIPMENT_SELECT)
      .maybeSingle();
    if (insertError) {
      if (/duplicate|unique/i.test(insertError.message)) {
        const again = await loadShipments(params.supabase, params.orderId);
        if (again.ok) {
          for (const row of again.rows) byIndex.set(row.parcel_index, row);
          if (byIndex.has(index)) continue;
        }
      }
      return fail(byIndex.size, packedParcels.length, index, insertError.message);
    }
    if (!inserted) {
      return fail(
        byIndex.size,
        packedParcels.length,
        index,
        "Could not store the parcel shipment.",
      );
    }
    byIndex.set(index, inserted as OrderShipmentRow);
    const quotedPence = quotedCosts[index] ?? 0;
    if (asPlanned(index) && !isWithinAllowance(cost, quotedPence)) {
      reportOverspend(
        { orderId: params.orderId, parcelIndex: index, quotedPence, actualPence: cost },
        params.deps?.captureMessage ?? Sentry.captureMessage.bind(Sentry),
      );
    }
  }

  const shipments = packedParcels.map((_, index) => byIndex.get(index)).filter(
    (row): row is OrderShipmentRow => Boolean(row),
  );
  if (shipments.length !== packedParcels.length) {
    return fail(
      shipments.length,
      packedParcels.length,
      shipments.length,
      "Not every parcel has a shipment.",
    );
  }

  const first = shipments[0]!;
  try {
    const outcome = await dispatchOrder(params.supabase, params.orderId, {
      trackingNumber: first.tracking_number,
      carrier: first.carrier,
      labelUrl: first.label_url,
      shippoShipmentId: first.shippo_shipment_id,
      shippoTransactionId: first.shippo_transaction_id,
    });
    if (outcome.action === "invalid_status") {
      return fail(
        shipments.length,
        packedParcels.length,
        packedParcels.length - 1,
        `Cannot dispatch order in status ${outcome.status}.`,
      );
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return fail(
      shipments.length,
      packedParcels.length,
      packedParcels.length - 1,
      reason,
    );
  }

  await clearAutoLabelFailure(params.supabase, params.orderId);
  if (chargeSeller) {
    const extraTotal = shipments.reduce(
      (sum, row) => sum + parcelExtra(row.parcel_index, row.label_cost_pence),
      0,
    );
    await recoverSellerExtraLabelCost({
      orderId: params.orderId,
      extraPence: extraTotal,
      deps: params.deps,
    });
  }
  return { ok: true, shipments, dispatched: true };
}
