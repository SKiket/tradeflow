import type { SizeClass } from "@/lib/orders/delivery-rates";

/** Placeholder parcel sizes in cm. Tune at go-live. */
export const SIZE_CLASS_CM: Record<
  SizeClass,
  { length: string; width: string; height: string }
> = {
  letter: { length: "35", width: "25", height: "3" },
  small: { length: "45", width: "35", height: "16" },
  medium: { length: "61", width: "46", height: "46" },
  large: { length: "80", width: "60", height: "50" },
};
