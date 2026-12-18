import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import {
  deliveryChoiceFromCheckoutSession,
  loadOrderSizeClass,
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import { getStripe } from "@/lib/stripe/client";

/**
 * Persist delivery_method + fee/size/courier from a Checkout Session.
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

  const [{ data: orderRow }, sizeClass] = await Promise.all([
    supabase
      .from("orders")
      .select(
        "total_pence, businesses(delivery_collect_enabled, delivery_standard_enabled, delivery_free_threshold_pence)",
      )
      .eq("id", orderId)
      .maybeSingle(),
    loadOrderSizeClass(supabase, orderId),
  ]);

  const businessRaw = orderRow?.businesses as
    | {
        delivery_collect_enabled?: boolean | null;
        delivery_standard_enabled?: boolean | null;
        delivery_free_threshold_pence?: number | null;
      }
    | {
        delivery_collect_enabled?: boolean | null;
        delivery_standard_enabled?: boolean | null;
        delivery_free_threshold_pence?: number | null;
      }[]
    | null
    | undefined;
  const business = Array.isArray(businessRaw) ? businessRaw[0] : businessRaw;
  const settings = parseShopDeliverySettings(business ?? {});
  const goodsTotalPence =
    typeof orderRow?.total_pence === "number" ? orderRow.total_pence : 0;

  const fields = orderDeliveryPersistFields({
    settings,
    goodsTotalPence,
    sizeClass,
    method: choice.method,
  });

  // Prefer the amount Stripe actually charged for the buyer fee.
  const deliveryFeePence =
    choice.method === "delivery" ? choice.feePence : fields.delivery_fee_pence;

  const { data, error } = await supabase
    .from("orders")
    .update({
      delivery_method: choice.method,
      delivery_fee_pence: deliveryFeePence,
      delivery_size_class: fields.delivery_size_class,
      delivery_courier_cost_pence: fields.delivery_courier_cost_pence,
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
