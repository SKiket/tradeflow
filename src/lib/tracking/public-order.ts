import { cache } from "react";

import { parseAccentHex } from "@/lib/brand/accent";
import { unwrapRelation } from "@/lib/orders/display";
import { isMissingColumnError } from "@/lib/orders/delivery-options";
import type { OrderStatus } from "@/lib/orders/status";
import { createAdminClient } from "@/lib/supabase/admin";

import { collectDetailsFromRow } from "@/lib/orders/collect-details";
import { collectByOrNull } from "@/lib/orders/collect-window";

import { readyForCollectionAtOrNull } from "./collect-tracking";
import { carrierTrackingUrl } from "./carrier";
import {
  parseCarrierTrackingStatus,
  type CarrierTrackingStatus,
} from "./carrier-status-copy";

export const PUBLIC_ORDER_REF_RE = /^TF-[A-Za-z0-9-]{4,48}$/;

export type PublicTrackingItem = {
  productName: string;
  variantLabel: string | null;
  quantity: number;
};

export type PublicTrackingEvent = {
  status: string;
  at: string;
};

export type PublicTrackingShipment = {
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelStatus: "issued" | null;
};

/** Buyer-safe per-parcel row. Present only when the order has more than one shipment. */
export type PublicTrackingParcel = {
  index: number;
  carrier: string;
  trackingNumber: string;
  status: string | null;
};

export type PublicTrackingOrder = {
  orderRef: string;
  status: OrderStatus;
  createdAt: string;
  totalPence: number;
  deliveryFeePence: number;
  refundedAmountPence: number;
  businessName: string;
  businessSlug: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  accentColor: string | null;
  /** Shop WhatsApp when configured — for tracking help deep-links only. */
  whatsappPhoneE164: string | null;
  /** Buyer delivery choice from checkout (collect | delivery | null). */
  deliveryMethod: string | null;
  /** When the seller marked a collect order ready. Null if not ready or column missing. */
  readyForCollectionAt: string | null;
  collectAddress: string | null;
  collectHours: string | null;
  collectInstructions: string | null;
  /** Collection deadline. Null when unset, not ready, or column missing. */
  collectBy: string | null;
  /** Confirmed collection time, buyer's words. Null until the seller confirms. */
  collectAgreedText: string | null;
  /** Shop will consider another collection place. False when unset or column missing. */
  collectFlexible: boolean;
  deliveryService: string | null;
  estimatedDeliveryFrom: string | null;
  estimatedDeliveryTo: string | null;
  /** Seller dispatch deadline YYYY-MM-DD. Used for live late copy. */
  dispatchBy: string | null;
  /** Carrier tracking_status when known (null/UNKNOWN omitted). */
  carrierTrackingStatus: CarrierTrackingStatus | null;
  carrierTrackingUpdatedAt: string | null;
  items: PublicTrackingItem[];
  shipment: PublicTrackingShipment | null;
  /** Set only for multi-parcel auto-labelled orders. */
  parcels?: PublicTrackingParcel[];
  history: PublicTrackingEvent[];
};

type VariantJoin = {
  label: string | null;
  products: { name: string } | { name: string }[] | null;
} | null;

/**
 * Public tracking payload for an order_ref.
 *
 * Service-role client; RLS is not loosened. Selects only buyer-safe columns.
 * Internal ids, customer contact, Stripe, Shippo ids, label PDFs, and
 * shipping address are read only when needed to join, then dropped.
 */
export const fetchPublicTrackingOrder = cache(
  async (orderRef: string): Promise<PublicTrackingOrder | null> => {
    const trimmed = decodeURIComponent(orderRef).trim();
    if (!PUBLIC_ORDER_REF_RE.test(trimmed)) return null;

    const supabase = createAdminClient();
    const trackingSelectWithEstimate =
      "id, order_ref, status, created_at, total_pence, delivery_fee_pence, refunded_amount_pence, delivery_method, delivery_service, estimated_delivery_from, estimated_delivery_to, dispatch_by, dispatch_carrier, dispatch_tracking_number, dispatch_label_url, tracking_status, tracking_updated_at, businesses(name, slug, logo_url, banner_url, storefront_accent_color, whatsapp_phone_e164)";
    const trackingSelectWithEstimateNoService =
      "id, order_ref, status, created_at, total_pence, delivery_fee_pence, refunded_amount_pence, delivery_method, estimated_delivery_from, estimated_delivery_to, dispatch_by, dispatch_carrier, dispatch_tracking_number, dispatch_label_url, tracking_status, tracking_updated_at, businesses(name, slug, logo_url, banner_url, storefront_accent_color, whatsapp_phone_e164)";
    const trackingSelectNoEstimate =
      "id, order_ref, status, created_at, total_pence, delivery_fee_pence, refunded_amount_pence, delivery_method, dispatch_carrier, dispatch_tracking_number, dispatch_label_url, tracking_status, tracking_updated_at, businesses(name, slug, logo_url, banner_url, storefront_accent_color, whatsapp_phone_e164)";
    let { data: order, error: orderError } = await supabase
      .from("orders")
      .select(trackingSelectWithEstimate)
      .eq("order_ref", trimmed)
      .is("deleted_at", null)
      .maybeSingle();
    if (orderError) {
      const noService = await supabase
        .from("orders")
        .select(trackingSelectWithEstimateNoService)
        .eq("order_ref", trimmed)
        .is("deleted_at", null)
        .maybeSingle();
      if (!noService.error) {
        order = noService.data as typeof order;
        orderError = noService.error;
      } else {
        const retry = await supabase
          .from("orders")
          .select(trackingSelectNoEstimate)
          .eq("order_ref", trimmed)
          .is("deleted_at", null)
          .maybeSingle();
        order = retry.data as typeof order;
        orderError = retry.error;
      }
    }

    if (orderError) {
      throw new Error(`tracking order lookup failed: ${orderError.message}`);
    }
    if (!order) return null;

    const orderId = order.id as string;

    let readyForCollectionAt: string | null = null;
    const readyLookup = await supabase
      .from("orders")
      .select("ready_for_collection_at")
      .eq("id", orderId)
      .maybeSingle();
    if (readyLookup.error) {
      if (
        !isMissingColumnError(
          readyLookup.error.message,
          "ready_for_collection_at",
        )
      ) {
        throw new Error(
          `tracking ready lookup failed: ${readyLookup.error.message}`,
        );
      }
    } else {
      readyForCollectionAt = readyForCollectionAtOrNull(
        (readyLookup.data as { ready_for_collection_at?: unknown } | null)
          ?.ready_for_collection_at,
      );
    }

    const [{ data: itemRows, error: itemError }, { data: historyRows, error: historyError }] =
      await Promise.all([
        supabase
          .from("order_items")
          .select("quantity, product_variants(label, products(name))")
          .eq("order_id", orderId)
          .order("created_at", { ascending: true }),
        supabase
          .from("order_status_history")
          .select("to_status, changed_at")
          .eq("order_id", orderId)
          .order("changed_at", { ascending: true }),
      ]);

    if (itemError) {
      throw new Error(`tracking items lookup failed: ${itemError.message}`);
    }
    if (historyError) {
      throw new Error(`tracking history lookup failed: ${historyError.message}`);
    }

    const items: PublicTrackingItem[] = (itemRows ?? []).map((row) => {
      const variant = unwrapRelation(row.product_variants as VariantJoin | VariantJoin[]);
      const product = unwrapRelation(variant?.products);
      return {
        productName: product?.name ?? "Item",
        variantLabel: variant?.label ?? null,
        quantity: row.quantity as number,
      };
    });

    const history: PublicTrackingEvent[] = (historyRows ?? []).map((row) => ({
      status: row.to_status as string,
      at: row.changed_at as string,
    }));

    const deliveryMethodEarly =
      typeof order.delivery_method === "string"
        ? order.delivery_method.trim() || null
        : null;
    let parcels: PublicTrackingParcel[] | undefined;
    if (deliveryMethodEarly !== "collect") {
      const { data: shipmentRows, error: shipmentError } = await supabase
        .from("order_shipments")
        .select("parcel_index, carrier, tracking_number, tracking_status")
        .eq("order_id", orderId)
        .order("parcel_index", { ascending: true });
      if (shipmentError) {
        console.warn("[tracking] shipment list skipped", {
          message: shipmentError.message,
        });
      } else if ((shipmentRows ?? []).length > 1) {
        parcels = (shipmentRows ?? []).map((row) => ({
          index: Number(row.parcel_index ?? 0) + 1,
          carrier: typeof row.carrier === "string" ? row.carrier.trim() : "",
          trackingNumber:
            typeof row.tracking_number === "string"
              ? row.tracking_number.trim()
              : "",
          status:
            typeof row.tracking_status === "string"
              ? row.tracking_status
              : null,
        }));
      }
    }

    const carrier = (order.dispatch_carrier as string | null)?.trim() || null;
    const trackingNumber =
      (order.dispatch_tracking_number as string | null)?.trim() || null;
    const labelIssued = Boolean(
      (order.dispatch_label_url as string | null)?.trim(),
    );
    const shipment =
      carrier || trackingNumber || labelIssued
        ? {
            carrier,
            trackingNumber,
            trackingUrl: carrierTrackingUrl(carrier, trackingNumber),
            labelStatus: labelIssued ? ("issued" as const) : null,
          }
        : null;

    const business = unwrapRelation(
      order.businesses as
        | {
            name: string;
            slug: string | null;
            logo_url: string | null;
            banner_url: string | null;
            storefront_accent_color: string | null;
            whatsapp_phone_e164: string | null;
          }
        | {
            name: string;
            slug: string | null;
            logo_url: string | null;
            banner_url: string | null;
            storefront_accent_color: string | null;
            whatsapp_phone_e164: string | null;
          }[]
        | null,
    );

    const phone = business?.whatsapp_phone_e164?.trim() || null;

    const carrierTrackingStatus = parseCarrierTrackingStatus(
      order.tracking_status as string | null,
    );
    const carrierTrackingUpdatedAt =
      typeof order.tracking_updated_at === "string"
        ? order.tracking_updated_at
        : null;

    const deliveryMethod =
      typeof order.delivery_method === "string"
        ? order.delivery_method.trim() || null
        : null;

    let collectAddress: string | null = null;
    let collectHours: string | null = null;
    let collectInstructions: string | null = null;
    let collectBy: string | null = null;
    let collectAgreedText: string | null = null;
    let collectFlexible = false;
    if (deliveryMethod === "collect" && readyForCollectionAt) {
      let agreedLookup = await supabase
        .from("orders")
        .select("collect_proposed_text, collect_confirmed_at, collect_agreed_text")
        .eq("id", orderId)
        .maybeSingle();
      if (
        agreedLookup.error &&
        isMissingColumnError(agreedLookup.error.message, "collect_agreed_text")
      ) {
        agreedLookup = await supabase
          .from("orders")
          .select("collect_proposed_text, collect_confirmed_at")
          .eq("id", orderId)
          .maybeSingle();
      }
      if (!agreedLookup.error) {
        const agreed = agreedLookup.data as {
          collect_proposed_text?: unknown;
          collect_confirmed_at?: unknown;
          collect_agreed_text?: unknown;
        } | null;
        const confirmed =
          typeof agreed?.collect_confirmed_at === "string" &&
          agreed.collect_confirmed_at.trim();
        const agreedText =
          typeof agreed?.collect_agreed_text === "string"
            ? agreed.collect_agreed_text.trim()
            : "";
        const proposedText =
          typeof agreed?.collect_proposed_text === "string"
            ? agreed.collect_proposed_text.trim()
            : "";
        if (confirmed && agreedText) collectAgreedText = agreedText;
        else if (confirmed && proposedText) collectAgreedText = proposedText;
      }
      const collectByLookup = await supabase
        .from("orders")
        .select("collect_by")
        .eq("id", orderId)
        .maybeSingle();
      if (!collectByLookup.error) {
        collectBy = collectByOrNull(
          (collectByLookup.data as { collect_by?: unknown } | null)?.collect_by,
        );
      }
      const { data: orderBiz } = await supabase
        .from("orders")
        .select("business_id")
        .eq("id", orderId)
        .maybeSingle();
      const businessId =
        typeof orderBiz?.business_id === "string" ? orderBiz.business_id : null;
      if (businessId) {
        let detailsLookup = await supabase
          .from("businesses")
          .select(
            "collect_address, collect_hours, collect_instructions, collect_flexible",
          )
          .eq("id", businessId)
          .maybeSingle();
        if (
          detailsLookup.error &&
          isMissingColumnError(detailsLookup.error.message, "collect_flexible")
        ) {
          detailsLookup = await supabase
            .from("businesses")
            .select("collect_address, collect_hours, collect_instructions")
            .eq("id", businessId)
            .maybeSingle();
        }
        if (!detailsLookup.error) {
          const details = collectDetailsFromRow(detailsLookup.data);
          collectAddress = details.address;
          collectHours = details.hours;
          collectInstructions = details.instructions;
          collectFlexible =
            (detailsLookup.data as { collect_flexible?: unknown } | null)
              ?.collect_flexible === true;
        }
      }
    }

    return {
      orderRef: order.order_ref as string,
      status: order.status as OrderStatus,
      createdAt: order.created_at as string,
      totalPence: order.total_pence as number,
      deliveryFeePence:
        typeof order.delivery_fee_pence === "number"
          ? Math.max(0, order.delivery_fee_pence as number)
          : 0,
      refundedAmountPence: (order.refunded_amount_pence as number) ?? 0,
      businessName: business?.name ?? "Shop",
      businessSlug: business?.slug?.trim() || null,
      logoUrl: business?.logo_url ?? null,
      bannerUrl: business?.banner_url ?? null,
      accentColor: parseAccentHex(business?.storefront_accent_color),
      whatsappPhoneE164: phone,
      deliveryMethod,
      readyForCollectionAt,
      collectAddress,
      collectHours,
      collectInstructions,
      collectBy,
      collectAgreedText,
      collectFlexible,
      deliveryService:
        typeof (order as { delivery_service?: unknown }).delivery_service ===
        "string"
          ? String(
              (order as { delivery_service: string }).delivery_service,
            ).trim() || null
          : null,
      estimatedDeliveryFrom:
        typeof (order as { estimated_delivery_from?: unknown })
          .estimated_delivery_from === "string"
          ? String(
              (order as { estimated_delivery_from: string })
                .estimated_delivery_from,
            ).slice(0, 10)
          : null,
      estimatedDeliveryTo:
        typeof (order as { estimated_delivery_to?: unknown })
          .estimated_delivery_to === "string"
          ? String(
              (order as { estimated_delivery_to: string }).estimated_delivery_to,
            ).slice(0, 10)
          : null,
      dispatchBy:
        typeof (order as { dispatch_by?: unknown }).dispatch_by === "string"
          ? String((order as { dispatch_by: string }).dispatch_by).slice(0, 10)
          : null,
      carrierTrackingStatus:
        deliveryMethod === "collect" ? null : carrierTrackingStatus,
      carrierTrackingUpdatedAt:
        deliveryMethod === "collect" ? null : carrierTrackingUpdatedAt,
      items,
      shipment: deliveryMethod === "collect" ? null : shipment,
      ...(deliveryMethod !== "collect" && parcels ? { parcels } : {}),
      history,
    };
  },
);

export type PublicReturnSlip = {
  orderRef: string;
  status: string;
  businessName: string;
  returnAddress: {
    line1: string | null;
    city: string | null;
    postcode: string | null;
  };
  items: PublicTrackingItem[];
};

export async function fetchPublicReturnSlip(
  orderRef: string,
): Promise<PublicReturnSlip | null> {
  const trimmed = decodeURIComponent(orderRef).trim();
  if (!PUBLIC_ORDER_REF_RE.test(trimmed)) return null;

  const supabase = createAdminClient();
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, status, businesses(name, dispatch_address_line1, dispatch_city, dispatch_postcode)",
    )
    .eq("order_ref", trimmed)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    throw new Error(`return slip lookup failed: ${error.message}`);
  }
  if (!order) return null;

  const { data: itemRows, error: itemError } = await supabase
    .from("order_items")
    .select("quantity, product_variants(label, products(name))")
    .eq("order_id", order.id as string)
    .order("created_at", { ascending: true });

  if (itemError) {
    throw new Error(`return slip items lookup failed: ${itemError.message}`);
  }

  const items: PublicTrackingItem[] = (itemRows ?? []).map((row) => {
    const variant = unwrapRelation(row.product_variants as VariantJoin | VariantJoin[]);
    const product = unwrapRelation(variant?.products);
    return {
      productName: product?.name ?? "Item",
      variantLabel: variant?.label ?? null,
      quantity: row.quantity as number,
    };
  });

  const business = unwrapRelation(
    order.businesses as
      | {
          name: string;
          dispatch_address_line1: string | null;
          dispatch_city: string | null;
          dispatch_postcode: string | null;
        }
      | {
          name: string;
          dispatch_address_line1: string | null;
          dispatch_city: string | null;
          dispatch_postcode: string | null;
        }[]
      | null,
  );

  return {
    orderRef: order.order_ref as string,
    status: order.status as string,
    businessName: business?.name ?? "Shop",
    returnAddress: {
      line1: business?.dispatch_address_line1?.trim() || null,
      city: business?.dispatch_city?.trim() || null,
      postcode: business?.dispatch_postcode?.trim() || null,
    },
    items,
  };
}
