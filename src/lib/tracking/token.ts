import { createHash, timingSafeEqual } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";

import { recordTokenFailure } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";

const ORDER_REF_RE = /^TF-[A-Za-z0-9-]{4,48}$/;
const DUMMY_TOKEN = "0".repeat(32);

/**
 * Read an order's tracking token. Separate lookup so order flows keep
 * working until the tracking_token migration is applied.
 */
export async function loadTrackingToken(
  supabase: SupabaseClient,
  orderId: string,
): Promise<string> {
  const { data, error } = await supabase
    .from("orders")
    .select("tracking_token")
    .eq("id", orderId)
    .maybeSingle();
  if (error) return "";
  const token = (data as { tracking_token?: unknown } | null)?.tracking_token;
  return typeof token === "string" ? token : "";
}

export function trackingTokenMatches(stored: string, given: string): boolean {
  const a = createHash("sha256").update(stored).digest();
  const b = createHash("sha256").update(given).digest();
  return timingSafeEqual(a, b) && stored.length > 0 && given.length > 0;
}

export function trackingTokenParam(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** True only when the order exists and the given token matches. */
export const hasTrackingAccess = cache(async (
  orderRef: string,
  token: string,
): Promise<boolean> => {
  let ref = "";
  try {
    ref = decodeURIComponent(orderRef).trim();
  } catch {
    ref = "";
  }
  let stored = "";
  if (ORDER_REF_RE.test(ref)) {
    const { data, error } = await createAdminClient()
      .from("orders")
      .select("tracking_token")
      .eq("order_ref", ref)
      .is("deleted_at", null)
      .maybeSingle();
    const value = error
      ? null
      : (data as { tracking_token?: unknown } | null)?.tracking_token;
    if (typeof value === "string") stored = value;
  }
  const matches = trackingTokenMatches(stored || DUMMY_TOKEN, token);
  const allowed = Boolean(stored) && matches;
  if (!allowed) await recordTokenFailure(orderRef);
  return allowed;
});
