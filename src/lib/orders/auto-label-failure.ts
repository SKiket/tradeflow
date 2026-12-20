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

const ATTEMPT_SUFFIX = /#(\d+)$/;

export const MAX_AUTO_LABEL_NOTIFY_ATTEMPTS = 3;

export function autoLabelFailureReason(
  stored: string | null | undefined,
): string | null {
  if (typeof stored !== "string" || !stored.trim()) return null;
  return stored.replace(ATTEMPT_SUFFIX, "");
}

export function autoLabelNotifyAttempts(
  stored: string | null | undefined,
): number {
  if (typeof stored !== "string") return 0;
  const match = stored.match(ATTEMPT_SUFFIX);
  if (!match) return 0;
  const n = Number.parseInt(match[1] ?? "0", 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function formatAutoLabelFailure(code: string, attempts: number): string {
  const reason = autoLabelFailureReason(code) ?? code;
  return attempts > 0 ? `${reason}#${attempts}` : reason;
}

export function isPermanentAutoLabelFailure(
  code: string | null | undefined,
): boolean {
  const reason = autoLabelFailureReason(code);
  return (
    typeof reason === "string" &&
    (PERMANENT_AUTO_LABEL_FAILURES as readonly string[]).includes(reason)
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
