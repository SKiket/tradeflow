/**
 * Derive a delivery size class from real product measurements.
 * Thresholds come from SIZE_CLASS_CM and PARCEL_MAX_GRAMS.
 */

import { SIZE_CLASSES, type SizeClass } from "@/lib/orders/delivery-rates";
import {
  PARCEL_MAX_GRAMS,
  SIZE_CLASS_CM,
} from "@/lib/shipping/parcel-dimensions";

export type ProductMeasurements = {
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  weightGrams: number;
};

export type ProductPreset = ProductMeasurements & {
  id: string;
};

/** 10% packaging allowance on each side before comparing to the box. */
const SIDE_ALLOWANCE = 1.1;

function positive(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function sortedSides(a: number, b: number, c: number): [number, number, number] {
  return [a, b, c].sort((x, y) => y - x) as [number, number, number];
}

function boxSidesMm(size: SizeClass): [number, number, number] {
  const box = SIZE_CLASS_CM[size];
  return sortedSides(
    Number(box.length) * 10,
    Number(box.width) * 10,
    Number(box.height) * 10,
  );
}

function sidesFit(
  product: [number, number, number],
  box: [number, number, number],
): boolean {
  return (
    product[0] <= box[0] + 1e-6 &&
    product[1] <= box[1] + 1e-6 &&
    product[2] <= box[2] + 1e-6
  );
}

/**
 * Smallest class whose box fits all three sides (after the packaging
 * allowance, orientation ignored) and whose max grams fits the weight.
 * Null when nothing fits.
 */
export function sizeClassFromMeasurements(
  input: ProductMeasurements,
): SizeClass | null {
  if (
    !positive(input.lengthMm) ||
    !positive(input.widthMm) ||
    !positive(input.heightMm) ||
    !positive(input.weightGrams)
  ) {
    return null;
  }

  const packed = sortedSides(
    input.lengthMm * SIDE_ALLOWANCE,
    input.widthMm * SIDE_ALLOWANCE,
    input.heightMm * SIDE_ALLOWANCE,
  );

  for (const size of SIZE_CLASSES) {
    if (
      sidesFit(packed, boxSidesMm(size)) &&
      input.weightGrams <= PARCEL_MAX_GRAMS[size]
    ) {
      return size;
    }
  }
  return null;
}

/** True when weight and, if present, measurements fit a delivery class. */
export function productFitsDelivery(input: {
  lengthMm?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  weightGrams?: number | null;
}): boolean {
  if (
    typeof input.weightGrams === "number" &&
    input.weightGrams > PARCEL_MAX_GRAMS.large
  ) {
    return false;
  }
  if (
    typeof input.lengthMm === "number" &&
    typeof input.widthMm === "number" &&
    typeof input.heightMm === "number" &&
    typeof input.weightGrams === "number"
  ) {
    return (
      sizeClassFromMeasurements({
        lengthMm: input.lengthMm,
        widthMm: input.widthMm,
        heightMm: input.heightMm,
        weightGrams: input.weightGrams,
      }) !== null
    );
  }
  return true;
}

/** Typical packed items. Values are placeholders; tune before launch. */
export const PRESETS: readonly ProductPreset[] = [
  // tune before launch
  { id: "tea_pouch", lengthMm: 180, widthMm: 120, heightMm: 40, weightGrams: 120 },
  // tune before launch
  { id: "tea_tin", lengthMm: 110, widthMm: 110, heightMm: 140, weightGrams: 180 },
  // tune before launch
  { id: "bottle_500ml", lengthMm: 70, widthMm: 70, heightMm: 240, weightGrams: 550 },
  // tune before launch
  { id: "mug", lengthMm: 120, widthMm: 90, heightMm: 100, weightGrams: 350 },
  // tune before launch
  { id: "boxed_teapot", lengthMm: 220, widthMm: 180, heightMm: 160, weightGrams: 900 },
  // tune before launch
  { id: "t_shirt", lengthMm: 300, widthMm: 220, heightMm: 20, weightGrams: 200 },
  // tune before launch
  { id: "jumper", lengthMm: 320, widthMm: 250, heightMm: 50, weightGrams: 450 },
  // tune before launch
  { id: "small_box", lengthMm: 200, widthMm: 150, heightMm: 80, weightGrams: 400 },
];

export type WeightHint = {
  /** Text found in the name, e.g. "100g" or "0.5l". */
  matched: string;
  /** Grams read from the name, before the packaging allowance. */
  parsedGrams: number;
  /** Suggested packed weight, including the packaging allowance. */
  suggestedGrams: number;
};

const NAME_WEIGHT =
  /(\d+(?:[.,]\d+)?)\s*(kg|ml|g|l)\b/i;

/**
 * Suggestion only. Never saved unless the seller taps it.
 * g/kg add 40g packaging; ml/l count as 1g per ml and add 80g.
 */
export function weightHintFromName(name: string): WeightHint | null {
  const match = NAME_WEIGHT.exec(name);
  if (!match) return null;

  const amount = Number(match[1].replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const unit = match[2].toLowerCase();
  let parsedGrams = 0;
  let allowance = 40;
  if (unit === "kg") parsedGrams = amount * 1000;
  else if (unit === "g") parsedGrams = amount;
  else if (unit === "l") {
    parsedGrams = amount * 1000;
    allowance = 80;
  } else if (unit === "ml") {
    parsedGrams = amount;
    allowance = 80;
  } else {
    return null;
  }

  const rounded = Math.round(parsedGrams);
  if (rounded < 1) return null;

  return {
    matched: match[0].replace(/\s+/g, ""),
    parsedGrams: rounded,
    suggestedGrams: rounded + allowance,
  };
}
