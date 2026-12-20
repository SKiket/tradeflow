import type { SupabaseClient } from "@supabase/supabase-js";

export const PERMANENT_AUTO_LABEL_FAILURES = [
  "label_cost_too_high",
  "no_suitable_service",
  "address",
] as const;

const ADDRESS_MESSAGES = [
  "Set your dispatch address in Settings before buying a shipping label.",
  "Your dispatch postcode is not a valid UK postcode. Update it in Settings.",
  "The delivery postcode is not a valid UK postcode. The order was not dispatched.",
  "This order has no delivery address. The buyer must complete Checkout with a shipping address before dispatch.",
  "Your dispatch address could not be validated. Update it in Settings and try again.",
  "The delivery address could not be validated. The order was not dispatched.",
];

export function autoLabelFailureCode(params: {
  reason: string;
  bought: number;
  total: number;
}): string {
  if (params.bought > 0 && params.total > params.bought) return "partial";
  const reason = params.reason.trim();
  if (reason === "label_cost_too_high" || reason === "no_suitable_service") {
    return reason;
  }
  if (ADDRESS_MESSAGES.includes(reason) || /address|postcode/i.test(reason)) {
    return "address";
  }
  return "other";
}

export function isPermanentAutoLabelFailure(
  code: string | null | undefined,
): boolean {
  return (
    typeof code === "string" &&
    (PERMANENT_AUTO_LABEL_FAILURES as readonly string[]).includes(code)
  );
}

/** Ignore a missing column so packing still works before the migration. */
export async function clearAutoLabelFailure(
  supabase: SupabaseClient,
  orderId: string,
): Promise<void> {
  const { error } = await supabase
    .from("orders")
    .update({
      label_auto_failure: null,
      label_auto_notified_at: null,
    })
    .eq("id", orderId);
  if (error && !/label_auto_failure|label_auto_notified_at/i.test(error.message)) {
    console.warn("[auto-labels] could not clear failure", {
      orderId,
      error: error.message,
    });
  }
}
