import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import {
  deliveryChoiceFromCheckoutSession,
  isMissingColumnError,
  loadOrderPackResult,
  loadOrderSizeClass,
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  settingsForPackResult,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import { parseDeliveryService } from "@/lib/orders/delivery-rates";
import { largestParcelSize } from "@/lib/orders/parcel-packing";
import {
  liveServiceEstimate,
  loadDispatchSchedule,
} from "@/lib/orders/delivery-estimate";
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

  const packed = await loadOrderPackResult(supabase, orderId);
  const orderSelect =
    "total_pence, businesses(delivery_collect_enabled, delivery_standard_enabled, delivery_free_threshold_pence)";
  let { data: orderRow, error: orderLoadError } = await supabase
    .from("orders")
    .select(
      "total_pence, businesses(delivery_collect_enabled, delivery_standard_enabled, delivery_free_threshold_pence, next_day_enabled)",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (
    orderLoadError &&
    isMissingColumnError(orderLoadError.message, "next_day_enabled")
  ) {
    const retry = await supabase
      .from("orders")
      .select(orderSelect)
      .eq("id", orderId)
      .maybeSingle();
    orderRow = retry.data as typeof orderRow;
  }
  const parcels = packed.ok ? packed.parcels : null;
  const sizeClass = parcels
    ? largestParcelSize(parcels)
    : await loadOrderSizeClass(supabase, orderId);

  const businessRaw = orderRow?.businesses as
    | {
        delivery_collect_enabled?: boolean | null;
        delivery_standard_enabled?: boolean | null;
        delivery_free_threshold_pence?: number | null;
        next_day_enabled?: boolean | null;
      }
    | {
        delivery_collect_enabled?: boolean | null;
        delivery_standard_enabled?: boolean | null;
        delivery_free_threshold_pence?: number | null;
        next_day_enabled?: boolean | null;
      }[]
    | null
    | undefined;
  const business = Array.isArray(businessRaw) ? businessRaw[0] : businessRaw;
  const settings = parseShopDeliverySettings(business ?? {});
  const goodsTotalPence =
    typeof orderRow?.total_pence === "number" ? orderRow.total_pence : 0;

  const fields = orderDeliveryPersistFields({
    settings: settingsForPackResult(settings, packed),
    goodsTotalPence,
    sizeClass,
    method: choice.method,
    parcels,
    service: choice.service,
  });

  // Prefer the amount Stripe actually charged for the buyer fee.
  const deliveryFeePence =
    choice.method === "delivery" ? choice.feePence : fields.delivery_fee_pence;

  const persistUpdate = {
    delivery_method: choice.method,
    delivery_fee_pence: deliveryFeePence,
    delivery_size_class: fields.delivery_size_class,
    delivery_courier_cost_pence: fields.delivery_courier_cost_pence,
    delivery_parcels: fields.delivery_parcels,
    delivery_service: fields.delivery_service,
  };
  let { data, error } = await supabase
    .from("orders")
    .update(persistUpdate)
    .eq("id", orderId)
    .is("delivery_method", null)
    .select("id")
    .maybeSingle();
  if (error && isMissingColumnError(error.message, "delivery_service")) {
    const { delivery_service: _svc, ...withoutService } = persistUpdate;
    const retry = await supabase
      .from("orders")
      .update(withoutService)
      .eq("id", orderId)
      .is("delivery_method", null)
      .select("id")
      .maybeSingle();
    data = retry.data;
    error = retry.error;
  }
  if (error && isMissingColumnError(error.message, "delivery_parcels")) {
    const { delivery_parcels: _ignored, ...withoutParcels } = persistUpdate;
    const retry = await supabase
      .from("orders")
      .update(withoutParcels)
      .eq("id", orderId)
      .is("delivery_method", null)
      .select("id")
      .maybeSingle();
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    console.error("[delivery] persist failed", {
      orderId,
      message: error.message,
    });
    return { ...choice, wrote: false };
  }

  return { ...choice, wrote: Boolean(data) };
}

/**
 * Store Standard dispatch/delivery estimate dates from the paid time.
 * Collect orders leave the three date columns null. Idempotent if already set.
 */
export async function persistOrderDeliveryEstimate(
  supabase: SupabaseClient,
  orderId: string,
  paidAt: Date = new Date(),
): Promise<void> {
  const withDates = await supabase
    .from("orders")
    .select("delivery_method, business_id, dispatch_by, delivery_service")
    .eq("id", orderId)
    .maybeSingle();
  let row = withDates.data as
    | {
        delivery_method?: string | null;
        business_id?: string | null;
        dispatch_by?: string | null;
        delivery_service?: string | null;
      }
    | null;
  if (withDates.error) {
    if (isMissingColumnError(withDates.error.message, "dispatch_by")) return;
    if (isMissingColumnError(withDates.error.message, "delivery_service")) {
      const retry = await supabase
        .from("orders")
        .select("delivery_method, business_id, dispatch_by")
        .eq("id", orderId)
        .maybeSingle();
      if (retry.error) {
        if (isMissingColumnError(retry.error.message, "dispatch_by")) return;
        console.error("[delivery-estimate] load failed", {
          orderId,
          message: retry.error.message,
        });
        return;
      }
      row = retry.data;
    } else {
      console.error("[delivery-estimate] load failed", {
        orderId,
        message: withDates.error.message,
      });
      return;
    }
  }
  if (!row) return;
  if (row.delivery_method !== "delivery") return;
  if (typeof row.dispatch_by === "string" && row.dispatch_by.trim()) return;

  const businessId =
    typeof row.business_id === "string" ? row.business_id : "";
  if (!businessId) return;

  const service = parseDeliveryService(row.delivery_service);
  const estimate = liveServiceEstimate(
    await loadDispatchSchedule(supabase, businessId),
    service,
    paidAt,
  );
  const { error } = await supabase
    .from("orders")
    .update({
      dispatch_by: estimate.dispatchBy,
      estimated_delivery_from: estimate.from,
      estimated_delivery_to: estimate.to,
    })
    .eq("id", orderId)
    .eq("delivery_method", "delivery");
  if (error && !isMissingColumnError(error.message, "dispatch_by")) {
    console.error("[delivery-estimate] persist failed", {
      orderId,
      message: error.message,
    });
  }
}
