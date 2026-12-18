import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import {
  deliveryChoiceFromCheckoutSession,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import { getStripe } from "@/lib/stripe/client";

/**
 * Persist delivery_method + delivery_fee_pence from a Checkout Session.
 * Idempotent: skips when delivery_method is already set.
 */
export async function persistOrderDeliveryChoice(
  supabase: SupabaseClient,
  orderId: string,
  session: Stripe.Checkout.Session,
): Promise<{ method: DeliveryMethod | null; feePence: number; wrote: boolean }> {
  let choice = deliveryChoiceFromCheckoutSession(session);

  // Expand shipping_rate when the event payload only has an id.
  const rateRef = session.shipping_cost?.shipping_rate;
  if (
    choice.method == null &&
    typeof rateRef === "string" &&
    rateRef.trim()
  ) {
    try {
      const rate = await getStripe().shippingRates.retrieve(rateRef);
      choice = deliveryChoiceFromCheckoutSession({
        shipping_cost: {
          amount_total: session.shipping_cost?.amount_total ?? null,
          shipping_rate: rate,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[delivery] shipping_rate retrieve failed", {
        orderId,
        message,
      });
    }
  }

  if (choice.method == null && choice.feePence === 0) {
    return { method: null, feePence: 0, wrote: false };
  }

  const { data, error } = await supabase
    .from("orders")
    .update({
      delivery_method: choice.method,
      delivery_fee_pence: choice.feePence,
    })
    .eq("id", orderId)
    .is("delivery_method", null)
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("[delivery] persist failed", {
      orderId,
      message: error.message,
    });
    return { ...choice, wrote: false };
  }

  return { ...choice, wrote: Boolean(data) };
}
