/**
 * Pack order lines into parcels from size class + weight (Step 33a).
 * First-fit decreasing by volume points; each bin is capped at a large parcel.
 */

import {
  DEFAULT_WEIGHT_GRAMS,
  PARCEL_CAPACITY_POINTS,
  PARCEL_MAX_GRAMS,
  SIZE_CLASSES,
  VOLUME_POINTS,
  parseSizeClass,
  type SizeClass,
} from "@/lib/orders/delivery-rates";

export type PackItem = {
  sizeClass: SizeClass | string | null | undefined;
  /** Null / omitted → size-class default. */
  weightGrams?: number | null;
  quantity: number;
  /** False when measurements fit no courier class. */
  fitsDelivery?: boolean;
};

export type PackedParcel = {
  size: SizeClass;
  weightGrams: number;
  points: number;
  units: number;
};

export type PackResult =
  | { ok: true; parcels: PackedParcel[] }
  | { ok: false; reason: "too_heavy" };

type Unit = {
  sizeClass: SizeClass;
  points: number;
  weightGrams: number;
  index: number;
};

type Bin = {
  points: number;
  weightGrams: number;
  units: number;
};

const LARGE_POINTS = PARCEL_CAPACITY_POINTS.large;
const LARGE_GRAMS = PARCEL_MAX_GRAMS.large;

function resolveWeightGrams(
  sizeClass: SizeClass,
  weightGrams: number | null | undefined,
): number {
  if (
    typeof weightGrams === "number" &&
    Number.isFinite(weightGrams) &&
    weightGrams > 0
  ) {
    return Math.floor(weightGrams);
  }
  return DEFAULT_WEIGHT_GRAMS[sizeClass];
}

function parcelSizeFor(points: number, weightGrams: number): SizeClass | null {
  for (const size of SIZE_CLASSES) {
    if (
      points <= PARCEL_CAPACITY_POINTS[size] &&
      weightGrams <= PARCEL_MAX_GRAMS[size]
    ) {
      return size;
    }
  }
  return null;
}

/**
 * Expand items to units, pack first-fit decreasing into large-parcel bins,
 * then label each bin with the smallest size class that fits its totals.
 */
export function packParcels(items: PackItem[]): PackResult {
  const units: Unit[] = [];
  let index = 0;
  for (const item of items) {
    const sizeClass = parseSizeClass(item.sizeClass);
    const qty =
      typeof item.quantity === "number" && item.quantity > 0
        ? Math.floor(item.quantity)
        : 0;
    const weightGrams = resolveWeightGrams(sizeClass, item.weightGrams);
    if (item.fitsDelivery === false || weightGrams > LARGE_GRAMS) {
      return { ok: false, reason: "too_heavy" };
    }
    for (let i = 0; i < qty; i += 1) {
      units.push({
        sizeClass,
        points: VOLUME_POINTS[sizeClass],
        weightGrams,
        index,
      });
      index += 1;
    }
  }

  units.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.weightGrams !== a.weightGrams) return b.weightGrams - a.weightGrams;
    return a.index - b.index;
  });

  const bins: Bin[] = [];
  for (const unit of units) {
    let placed = false;
    for (const bin of bins) {
      if (
        bin.points + unit.points <= LARGE_POINTS &&
        bin.weightGrams + unit.weightGrams <= LARGE_GRAMS
      ) {
        bin.points += unit.points;
        bin.weightGrams += unit.weightGrams;
        bin.units += 1;
        placed = true;
        break;
      }
    }
    if (!placed) {
      bins.push({
        points: unit.points,
        weightGrams: unit.weightGrams,
        units: 1,
      });
    }
  }

  const parcels: PackedParcel[] = [];
  for (const bin of bins) {
    const size = parcelSizeFor(bin.points, bin.weightGrams);
    if (!size) return { ok: false, reason: "too_heavy" };
    parcels.push({
      size,
      weightGrams: bin.weightGrams,
      points: bin.points,
      units: bin.units,
    });
  }
  return { ok: true, parcels };
}

export function largestParcelSize(parcels: PackedParcel[]): SizeClass {
  if (!parcels.length) return "small";
  let best: SizeClass = "letter";
  let bestRank = -1;
  for (const parcel of parcels) {
    const rank = SIZE_CLASSES.indexOf(parcel.size);
    if (rank > bestRank) {
      bestRank = rank;
      best = parcel.size;
    }
  }
  return best;
}

/** Persist shape on orders.delivery_parcels. */
export function parcelsForStorage(
  parcels: PackedParcel[],
): Array<{ size: SizeClass; weightGrams: number; units: number }> {
  return parcels.map((parcel) => ({
    size: parcel.size,
    weightGrams: parcel.weightGrams,
    units: parcel.units,
  }));
}

export function parseStoredParcels(
  raw: unknown,
): Array<{ size: SizeClass; weightGrams: number; units: number }> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: Array<{ size: SizeClass; weightGrams: number; units: number }> =
    [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const size = parseSizeClass(rec.size);
    const weightGrams =
      typeof rec.weightGrams === "number" && Number.isFinite(rec.weightGrams)
        ? Math.max(0, Math.floor(rec.weightGrams))
        : 0;
    const units =
      typeof rec.units === "number" && Number.isFinite(rec.units)
        ? Math.max(0, Math.floor(rec.units))
        : 0;
    out.push({ size, weightGrams, units });
  }
  return out.length ? out : null;
}

export function formatParcelBreakdown(
  parcels: Array<{ size: SizeClass; weightGrams: number }>,
  lang: string = "en",
): string | null {
  if (!parcels.length) return null;
  const fr = lang.trim().toLowerCase().startsWith("fr");
  const labels: Record<SizeClass, string> = fr
    ? { letter: "Lettre", small: "Petit", medium: "Moyen", large: "Grand" }
    : { letter: "Letter", small: "Small", medium: "Medium", large: "Large" };
  const parts = parcels.map((parcel) => {
    const kg = parcel.weightGrams / 1000;
    const kgText = fr
      ? `${kg.toFixed(1).replace(".", ",")}kg`
      : `${Number.isInteger(kg) ? String(kg) : kg.toFixed(1)}kg`;
    return `${labels[parcel.size]} (${kgText})`;
  });
  if (parcels.length === 1) {
    return fr ? `1 colis : ${parts[0]}` : `1 parcel: ${parts[0]}`;
  }
  return fr
    ? `${parcels.length} colis : ${parts.join(" + ")}`
    : `${parcels.length} parcels: ${parts.join(" + ")}`;
}
