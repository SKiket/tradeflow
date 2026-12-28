import type { SizeClass } from "@/lib/orders/delivery-rates";

/**
 * Courier boxes in cm.
 * Royal Mail: letter 35.3×25×2.5, small parcel 45×35×16, medium parcel 61×46×46.
 * Evri: longest side + 2× each other side ≤ 245 cm, and longest side ≤ 120 cm.
 * Large 70×45×40 gives 70+90+80 = 240, which stays inside the Evri limit.
 */
export const SIZE_CLASS_CM: Record<
  SizeClass,
  { length: string; width: string; height: string }
> = {
  letter: { length: "35.3", width: "25", height: "2.5" },
  small: { length: "45", width: "35", height: "16" },
  medium: { length: "61", width: "46", height: "46" },
  large: { length: "70", width: "45", height: "40" },
};

/** Max packed weight (g). Royal Mail medium/parcel services go up to 15 kg. */
export const PARCEL_MAX_GRAMS: Record<SizeClass, number> = {
  letter: 750,
  small: 2000,
  medium: 15000,
  large: 15000,
};
