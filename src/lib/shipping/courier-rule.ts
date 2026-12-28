/**
 * Automatic courier choice for packed-parcel labels (Step 34b-2a).
 */

export const ALLOWED_CARRIER_KEYS = [
  "dpduk",
  "evri",
  "hermesuk",
  "royalmail", // extend when Royal Mail is enabled
] as const;

/** Standard labels may take up to this many estimated days. Tune with live carrier data at go-live. */
export const STANDARD_MAX_DAYS = 3;

/** Extra pence allowed above the quoted courier cost. Tune with live carrier data at go-live. */
export const MAX_OVERSPEND_PENCE = 150;

export type CourierService = "standard" | "next_day";

export type CourierRateInput = {
  objectId?: string;
  carrier: string;
  service?: string;
  amount: string;
  estimatedDays: number | null;
  currency?: string;
};

export type ChooseRateResult<T extends CourierRateInput = CourierRateInput> =
  | { ok: true; rate: T }
  | { ok: false; reason: "label_cost_too_high" | "no_suitable_service" };

export function normalizeCarrierKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Convert a Shippo pound amount string to integer pence. */
export function poundsToPence(amount: string): number | null {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [poundsRaw, fracRaw = ""] = trimmed.split(".");
  const pounds = Number.parseInt(poundsRaw, 10);
  if (!Number.isFinite(pounds) || pounds < 0) return null;
  const padded = `${fracRaw}00`;
  let pence = Number.parseInt(padded.slice(0, 2), 10);
  if (!Number.isFinite(pence)) return null;
  if (fracRaw.length > 2 && Number.parseInt(fracRaw[2] ?? "0", 10) >= 5) {
    pence += 1;
  }
  return pounds * 100 + pence;
}

export function isAllowedCarrier(name: string): boolean {
  const key = normalizeCarrierKey(name);
  return (ALLOWED_CARRIER_KEYS as readonly string[]).includes(key);
}

export function isWithinAllowance(
  pricePence: number,
  quotedCourierCostPence: number,
): boolean {
  return pricePence <= quotedCourierCostPence + MAX_OVERSPEND_PENCE;
}

function daysForSort(days: number | null): number {
  return days == null ? Number.POSITIVE_INFINITY : days;
}

function isEligible(rate: CourierRateInput, service: CourierService): boolean {
  if (!isAllowedCarrier(rate.carrier)) return false;
  if (poundsToPence(rate.amount) == null) return false;
  if (service === "next_day") {
    return rate.estimatedDays != null && rate.estimatedDays <= 1;
  }
  return rate.estimatedDays == null || rate.estimatedDays <= STANDARD_MAX_DAYS;
}

export function chooseRate<T extends CourierRateInput>(params: {
  rates: T[];
  service: CourierService;
  quotedCourierCostPence: number;
  ignoreAllowance?: boolean;
}): ChooseRateResult<T> {
  const eligible = params.rates.filter((rate) => isEligible(rate, params.service));
  if (!eligible.length) {
    return { ok: false, reason: "no_suitable_service" };
  }

  const ranked = [...eligible].sort((a, b) => {
    const costA = poundsToPence(a.amount) ?? Number.POSITIVE_INFINITY;
    const costB = poundsToPence(b.amount) ?? Number.POSITIVE_INFINITY;
    if (costA !== costB) return costA - costB;
    const daysA = daysForSort(a.estimatedDays);
    const daysB = daysForSort(b.estimatedDays);
    if (daysA !== daysB) return daysA - daysB;
    return normalizeCarrierKey(a.carrier).localeCompare(
      normalizeCarrierKey(b.carrier),
    );
  });

  const chosen = ranked[0]!;
  const cost = poundsToPence(chosen.amount);
  if (cost == null) {
    return { ok: false, reason: "no_suitable_service" };
  }
  if (
    !params.ignoreAllowance &&
    cost > params.quotedCourierCostPence + MAX_OVERSPEND_PENCE
  ) {
    return { ok: false, reason: "label_cost_too_high" };
  }
  return { ok: true, rate: chosen };
}
