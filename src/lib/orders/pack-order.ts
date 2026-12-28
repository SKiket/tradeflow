/**
 * Step 34b-1 — seller packing marker. Status stays PAID until dispatch.
 * Uses the caller's Supabase client so RLS scopes orders to the shop.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  autoLabelFailureReason,
  clearAutoLabelFailure,
} from "@/lib/orders/auto-label-failure";
import { londonClock } from "@/lib/orders/delivery-estimate";
import {
  PARCEL_MAX_GRAMS,
  SIZE_CLASSES,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import { planLimitMessage } from "@/lib/orders/pack-copy";
import { parseStoredParcels } from "@/lib/orders/parcel-packing";
import { ORDER_STATUS } from "@/lib/orders/status";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export type PackedParcelRecord = {
  size: SizeClass;
  weightGrams: number;
  units?: number;
};

export type PackOrderResult =
  | {
      ok: true;
      action: "packed" | "updated" | "noop";
      orderId: string;
      packedAt: string;
      packedParcels: PackedParcelRecord[];
    }
  | { ok: false; error: string; orderId?: string; planLimit?: PlanLimitError };

export type UnpackOrderResult =
  | { ok: true; action: "unpacked" | "noop"; orderId: string }
  | { ok: false; error: string; orderId?: string };

export type PackAllSkip = {
  orderId: string;
  reason: string;
};

export type PackAllResult =
  | {
      ok: true;
      packed: number;
      skipped: number;
      skippedOrders: PackAllSkip[];
    }
  | { ok: false; error: string };

export type ToPackOrder = {
  id: string;
  orderRef: string;
  dispatchBy: string | null;
  overdue: boolean;
  itemsSummary: string;
  labelAutoFailure?: string | null;
};

const ORDER_PACK_SELECT =
  "id, order_ref, business_id, status, delivery_method, delivery_parcels, packed_at, packed_parcels, dispatch_by, deleted_at";

function isMissingPackedColumn(message: string | undefined): boolean {
  return Boolean(message && /packed_at|packed_parcels/i.test(message));
}

function sizeRank(size: SizeClass): number {
  return SIZE_CLASSES.indexOf(size);
}

export function validateSellerParcels(
  raw: unknown,
): { ok: true; parcels: PackedParcelRecord[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "Parcels must be a list of 1 to 10 parcels." };
  }
  if (raw.length < 1 || raw.length > 10) {
    return { ok: false, error: "Provide between 1 and 10 parcels." };
  }
  const parcels: PackedParcelRecord[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") {
      return { ok: false, error: "Each parcel needs a size and weight." };
    }
    const rec = row as Record<string, unknown>;
    if (
      rec.size !== "letter" &&
      rec.size !== "small" &&
      rec.size !== "medium" &&
      rec.size !== "large"
    ) {
      return {
        ok: false,
        error: "Parcel size must be letter, small, medium, or large.",
      };
    }
    const weight = rec.weightGrams;
    if (
      typeof weight !== "number" ||
      !Number.isInteger(weight) ||
      weight < 1 ||
      weight > PARCEL_MAX_GRAMS[rec.size]
    ) {
      return {
        ok: false,
        error: `Parcel weight must be a whole number of grams from 1 to ${PARCEL_MAX_GRAMS[rec.size]}.`,
      };
    }
    const parcel: PackedParcelRecord = {
      size: rec.size,
      weightGrams: weight,
    };
    if (rec.units !== undefined) {
      if (
        typeof rec.units !== "number" ||
        !Number.isInteger(rec.units) ||
        rec.units < 0
      ) {
        return { ok: false, error: "Parcel units must be a whole number." };
      }
      parcel.units = rec.units;
    }
    parcels.push(parcel);
  }
  return { ok: true, parcels };
}

export function parcelsFromQuote(raw: unknown): PackedParcelRecord[] | null {
  const stored = parseStoredParcels(raw);
  if (!stored?.length) return null;
  const validated = validateSellerParcels(
    stored.map((parcel) => ({
      size: parcel.size,
      weightGrams: parcel.weightGrams,
      units: parcel.units,
    })),
  );
  return validated.ok ? validated.parcels : null;
}

export function isParcelAsPlanned(
  parcel: PackedParcelRecord,
  planned: PackedParcelRecord | undefined,
): boolean {
  return (
    Boolean(planned) &&
    parcel.size === planned!.size &&
    parcel.weightGrams === planned!.weightGrams
  );
}

/** Sizes a seller may switch a planned parcel to: the planned size or larger. */
export function sizesFromPlan(planned: SizeClass): readonly SizeClass[] {
  return SIZE_CLASSES.slice(sizeRank(planned));
}

export type PlanLimitError =
  | { code: "count"; count: number }
  | { code: "size"; index: number; size: SizeClass }
  | { code: "weight"; index: number; size: SizeClass; maxGrams: number };

export function checkParcelsAgainstPlan(
  planned: PackedParcelRecord[],
  parcels: PackedParcelRecord[],
): PlanLimitError | null {
  if (parcels.length !== planned.length) {
    return { code: "count", count: planned.length };
  }
  for (let index = 0; index < parcels.length; index += 1) {
    const parcel = parcels[index]!;
    const plan = planned[index]!;
    if (isParcelAsPlanned(parcel, plan)) continue;
    if (sizeRank(parcel.size) < sizeRank(plan.size)) {
      return { code: "size", index, size: plan.size };
    }
    const maxGrams = PARCEL_MAX_GRAMS[parcel.size];
    if (parcel.weightGrams > maxGrams) {
      return { code: "weight", index, size: parcel.size, maxGrams };
    }
  }
  return null;
}

export function packingExceedsQuote(
  quoted: PackedParcelRecord[] | null,
  confirmed: PackedParcelRecord[],
): boolean {
  if (!quoted?.length || !confirmed.length) return false;
  const quotedSize = Math.max(...quoted.map((parcel) => sizeRank(parcel.size)));
  const confirmedSize = Math.max(
    ...confirmed.map((parcel) => sizeRank(parcel.size)),
  );
  const quotedWeight = quoted.reduce((sum, parcel) => sum + parcel.weightGrams, 0);
  const confirmedWeight = confirmed.reduce(
    (sum, parcel) => sum + parcel.weightGrams,
    0,
  );
  return confirmedSize > quotedSize || confirmedWeight > quotedWeight;
}

export function isDispatchOverdue(
  dispatchBy: string | null | undefined,
  todayYmd: string = londonClock(new Date()).ymd,
): boolean {
  if (!dispatchBy) return false;
  return dispatchBy.slice(0, 10) < todayYmd;
}

function ineligibleReason(row: {
  status?: string | null;
  delivery_method?: string | null;
}): string | null {
  if (row.delivery_method === "collect") {
    return "Collect orders do not need packing.";
  }
  if (row.delivery_method !== "delivery") {
    return "Only delivery orders can be packed.";
  }
  if (row.status === ORDER_STATUS.DISPATCHED || row.status === ORDER_STATUS.DELIVERED) {
    return "This order has already been dispatched.";
  }
  if (row.status !== ORDER_STATUS.PAID) {
    return `Cannot pack an order in status ${row.status ?? "unknown"}.`;
  }
  return null;
}

async function loadPackableOrder(
  supabase: SupabaseClient,
  orderId: string,
): Promise<
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; error: string }
> {
  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_PACK_SELECT)
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    if (isMissingPackedColumn(error.message)) {
      return { ok: false, error: "Packing is not available yet." };
    }
    return { ok: false, error: error.message };
  }
  if (!data) {
    return { ok: false, error: "Order not found." };
  }
  return { ok: true, row: data as Record<string, unknown> };
}

export async function packOrder(params: {
  supabase: SupabaseClient;
  orderId: string;
  parcels?: unknown;
}): Promise<PackOrderResult> {
  const loaded = await loadPackableOrder(params.supabase, params.orderId);
  if (!loaded.ok) return { ok: false, error: loaded.error, orderId: params.orderId };
  const row = loaded.row;
  const blocked = ineligibleReason({
    status: typeof row.status === "string" ? row.status : null,
    delivery_method:
      typeof row.delivery_method === "string" ? row.delivery_method : null,
  });
  if (blocked) {
    return { ok: false, error: blocked, orderId: params.orderId };
  }

  const alreadyPacked =
    typeof row.packed_at === "string" && row.packed_at.trim().length > 0;
  const supplied = params.parcels !== undefined;
  if (alreadyPacked && !supplied) {
    const existing =
      parcelsFromQuote(row.packed_parcels) ??
      parcelsFromQuote(row.delivery_parcels) ??
      [];
    return {
      ok: true,
      action: "noop",
      orderId: params.orderId,
      packedAt: String(row.packed_at),
      packedParcels: existing,
    };
  }

  let parcels: PackedParcelRecord[];
  if (supplied) {
    const validated = validateSellerParcels(params.parcels);
    if (!validated.ok) {
      return { ok: false, error: validated.error, orderId: params.orderId };
    }
    parcels = validated.parcels;
    const planned = parcelsFromQuote(row.delivery_parcels);
    const planLimit = planned ? checkParcelsAgainstPlan(planned, parcels) : null;
    if (planLimit) {
      return {
        ok: false,
        error: planLimitMessage(planLimit, "en"),
        orderId: params.orderId,
        planLimit,
      };
    }
  } else {
    const quoted = parcelsFromQuote(row.delivery_parcels);
    if (!quoted) {
      return {
        ok: false,
        error: "This order has no quoted parcels to pack.",
        orderId: params.orderId,
      };
    }
    parcels = quoted;
  }

  const packedAt = alreadyPacked ? String(row.packed_at) : new Date().toISOString();
  const { data, error } = await params.supabase
    .from("orders")
    .update({
      packed_at: packedAt,
      packed_parcels: parcels,
    })
    .eq("id", params.orderId)
    .eq("status", ORDER_STATUS.PAID)
    .select("id, packed_at, packed_parcels, status")
    .maybeSingle();
  if (error) {
    return { ok: false, error: error.message, orderId: params.orderId };
  }
  if (!data) {
    return {
      ok: false,
      error: "Could not mark this order packed.",
      orderId: params.orderId,
    };
  }
  await clearAutoLabelFailure(params.supabase, params.orderId);
  return {
    ok: true,
    action: alreadyPacked ? "updated" : "packed",
    orderId: params.orderId,
    packedAt: String(data.packed_at ?? packedAt),
    packedParcels: parcels,
  };
}

export async function unpackOrder(params: {
  supabase: SupabaseClient;
  orderId: string;
}): Promise<UnpackOrderResult> {
  const loaded = await loadPackableOrder(params.supabase, params.orderId);
  if (!loaded.ok) return { ok: false, error: loaded.error, orderId: params.orderId };
  const row = loaded.row;
  if (row.delivery_method === "collect") {
    return {
      ok: false,
      error: "Collect orders do not need packing.",
      orderId: params.orderId,
    };
  }
  if (row.status !== ORDER_STATUS.PAID) {
    return {
      ok: false,
      error:
        row.status === ORDER_STATUS.DISPATCHED ||
        row.status === ORDER_STATUS.DELIVERED
          ? "Cannot unpack a dispatched order."
          : `Cannot unpack an order in status ${String(row.status ?? "unknown")}.`,
      orderId: params.orderId,
    };
  }
  if (!(typeof row.packed_at === "string" && row.packed_at.trim())) {
    return { ok: true, action: "noop", orderId: params.orderId };
  }
  const { data, error } = await params.supabase
    .from("orders")
    .update({ packed_at: null, packed_parcels: null })
    .eq("id", params.orderId)
    .eq("status", ORDER_STATUS.PAID)
    .select("id")
    .maybeSingle();
  if (error) {
    return { ok: false, error: error.message, orderId: params.orderId };
  }
  if (!data) {
    return {
      ok: false,
      error: "Could not undo packing for this order.",
      orderId: params.orderId,
    };
  }
  await clearAutoLabelFailure(params.supabase, params.orderId);
  return { ok: true, action: "unpacked", orderId: params.orderId };
}

const IN_CHUNK = 200;

async function loadPackAllRows(
  supabase: SupabaseClient,
  orderIds?: string[],
): Promise<{ rows: Array<Record<string, unknown>>; error: string | null }> {
  if (orderIds?.length) {
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < orderIds.length; i += IN_CHUNK) {
      const slice = orderIds.slice(i, i + IN_CHUNK);
      const page = await fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("orders")
          .select(ORDER_PACK_SELECT)
          .is("deleted_at", null)
          .in("id", slice)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      );
      if (page.error) return { rows: [], error: page.error };
      rows.push(...page.rows);
    }
    return { rows, error: null };
  }

  return fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from("orders")
      .select(ORDER_PACK_SELECT)
      .is("deleted_at", null)
      .eq("status", ORDER_STATUS.PAID)
      .eq("delivery_method", "delivery")
      .is("packed_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
}

export async function packAll(params: {
  supabase: SupabaseClient;
  orderIds?: string[];
}): Promise<PackAllResult> {
  const listed = await loadPackAllRows(params.supabase, params.orderIds);
  if (listed.error) {
    if (isMissingPackedColumn(listed.error)) {
      return { ok: false, error: "Packing is not available yet." };
    }
    return { ok: false, error: listed.error };
  }

  const rows = listed.rows;
  const foundIds = new Set(rows.map((row) => String(row.id)));
  const skippedOrders: PackAllSkip[] = [];
  if (params.orderIds?.length) {
    for (const id of params.orderIds) {
      if (!foundIds.has(id)) {
        skippedOrders.push({ orderId: id, reason: "Order not found." });
      }
    }
  }

  let packed = 0;
  for (const row of rows) {
    const orderId = String(row.id);
    const blocked = ineligibleReason({
      status: typeof row.status === "string" ? row.status : null,
      delivery_method:
        typeof row.delivery_method === "string" ? row.delivery_method : null,
    });
    if (blocked) {
      skippedOrders.push({ orderId, reason: blocked });
      continue;
    }
    if (typeof row.packed_at === "string" && row.packed_at.trim()) {
      skippedOrders.push({ orderId, reason: "Already packed." });
      continue;
    }
    const result = await packOrder({ supabase: params.supabase, orderId });
    if (!result.ok) {
      skippedOrders.push({ orderId, reason: result.error });
      continue;
    }
    packed += 1;
  }

  return {
    ok: true,
    packed,
    skipped: skippedOrders.length,
    skippedOrders,
  };
}

export async function listToPackOrders(
  supabase: SupabaseClient,
  businessId: string,
  todayYmd: string = londonClock(new Date()).ymd,
  packed = false,
): Promise<{ ok: true; orders: ToPackOrder[] } | { ok: false; error: string }> {
  const listed = packed
    ? await fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("orders")
          .select(
            "id, order_ref, dispatch_by, packed_at, status, delivery_method, label_auto_failure",
          )
          .eq("business_id", businessId)
          .eq("status", ORDER_STATUS.PAID)
          .eq("delivery_method", "delivery")
          .is("deleted_at", null)
          .not("packed_at", "is", null)
          .order("id", { ascending: true })
          .range(from, to),
      )
    : await fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("orders")
          .select(
            "id, order_ref, dispatch_by, packed_at, status, delivery_method",
          )
          .eq("business_id", businessId)
          .eq("status", ORDER_STATUS.PAID)
          .eq("delivery_method", "delivery")
          .is("deleted_at", null)
          .is("packed_at", null)
          .order("id", { ascending: true })
          .range(from, to),
      );
  let data = listed.rows;
  let error = listed.error;
  if (error && packed && /label_auto_failure/i.test(error)) {
    const retry = await fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("orders")
        .select("id, order_ref, dispatch_by, packed_at, status, delivery_method")
        .eq("business_id", businessId)
        .eq("status", ORDER_STATUS.PAID)
        .eq("delivery_method", "delivery")
        .is("deleted_at", null)
        .not("packed_at", "is", null)
        .order("id", { ascending: true })
        .range(from, to),
    );
    data = retry.rows;
    error = retry.error;
  }
  if (error) {
    if (isMissingPackedColumn(error)) {
      return { ok: true, orders: [] };
    }
    return { ok: false, error };
  }

  const rows = [...data].sort((a, b) => {
    const left = typeof a.dispatch_by === "string" ? a.dispatch_by : "9999-99-99";
    const right = typeof b.dispatch_by === "string" ? b.dispatch_by : "9999-99-99";
    return left.localeCompare(right);
  });

  const ids = rows.map((row) => row.id as string);
  const summaries = new Map<string, string>();
  if (ids.length) {
    const items: Array<Record<string, unknown>> = [];
    for (let i = 0; i < ids.length; i += 100) {
      const slice = ids.slice(i, i + 100);
      const itemPage = await fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from("order_items")
          .select("id, order_id, quantity, product_variants(products(name))")
          .in("order_id", slice)
          .order("id", { ascending: true })
          .range(from, to),
      );
      if (itemPage.error) {
        return { ok: false, error: itemPage.error };
      }
      items.push(...itemPage.rows);
    }
    const grouped = new Map<string, string[]>();
    for (const item of items) {
      const orderId = String(item.order_id);
      const variantRaw = item.product_variants as unknown;
      const variant = (Array.isArray(variantRaw) ? variantRaw[0] : variantRaw) as {
        products?: { name?: string } | { name?: string }[] | null;
      } | null;
      const productRaw = variant?.products;
      const product = Array.isArray(productRaw) ? productRaw[0] : productRaw;
      const name = product?.name?.trim() || "Item";
      const qty = typeof item.quantity === "number" ? item.quantity : 1;
      const list = grouped.get(orderId) ?? [];
      list.push(`${qty}× ${name}`);
      grouped.set(orderId, list);
    }
    for (const [orderId, parts] of grouped) {
      summaries.set(orderId, parts.join(", "));
    }
  }

  return {
    ok: true,
    orders: rows.map((row) => {
      const dispatchBy =
        typeof row.dispatch_by === "string" ? row.dispatch_by.slice(0, 10) : null;
      return {
        id: row.id as string,
        orderRef: row.order_ref as string,
        dispatchBy,
        overdue: isDispatchOverdue(dispatchBy, todayYmd),
        itemsSummary: summaries.get(row.id as string) ?? "—",
        labelAutoFailure:
          typeof row.label_auto_failure === "string"
            ? autoLabelFailureReason(row.label_auto_failure)
            : null,
      };
    }),
  };
}

export async function listReadyToBuyOrders(
  supabase: SupabaseClient,
  businessId: string,
  todayYmd: string = londonClock(new Date()).ymd,
) {
  return listToPackOrders(supabase, businessId, todayYmd, true);
}
