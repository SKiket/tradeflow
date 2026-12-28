import type { SupabaseClient } from "@supabase/supabase-js";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { t } from "@/lib/i18n";
import {
  mapShippoRate,
  parcelShipmentTag,
  quotedCourierCostsForParcels,
} from "@/lib/orders/buy-order-labels";
import {
  parseDeliveryService,
  type DeliveryService,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import {
  isParcelAsPlanned,
  parcelsFromQuote,
  validateSellerParcels,
} from "@/lib/orders/pack-order";
import {
  extraPence,
  sellerExtraChargeEnabled,
} from "@/lib/orders/seller-extra-cost";
import { packCopy, resolvePackLang } from "@/lib/orders/pack-copy";
import {
  DispatchPrepError,
  loadValidatedShipAddresses,
} from "@/lib/orders/shipping-rates";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  chooseRate,
  isAllowedCarrier,
  isWithinAllowance,
  poundsToPence,
} from "@/lib/shipping/courier-rule";
import { SIZE_CLASS_CM } from "@/lib/shipping/parcel-dimensions";
import {
  ShippoClientError,
  createShipment,
  type ShippoRate,
} from "@/lib/shippo/client";

export const PARCEL_RATE_LIMIT = 10;

export function shippoQuoteMessageTexts(shipment: {
  messages?: Array<{ text?: string }>;
  rates?: Array<{ messages?: Array<{ text?: string }> }>;
}): string[] {
  const texts: string[] = [];
  for (const message of shipment.messages ?? []) {
    const text = message.text?.trim();
    if (text) texts.push(text);
  }
  for (const rate of shipment.rates ?? []) {
    for (const message of rate.messages ?? []) {
      const text = message.text?.trim();
      if (text) texts.push(text);
    }
  }
  return texts;
}

function noCourierQuoteError(params: {
  size: SizeClass;
  weightGrams: number;
  lang: string;
  status?: number;
  shippoMessages: string[];
}): ShippoClientError {
  const sizeLabel = packCopy(resolvePackLang(params.lang))[params.size];
  return new ShippoClientError(
    t("parcel.no_courier_quote", params.lang, {
      size: sizeLabel,
      weight: params.weightGrams,
    }),
    params.status ?? 400,
    undefined,
    {
      parcelSize: params.size,
      weightGrams: params.weightGrams,
      shippoMessages: params.shippoMessages,
    },
  );
}

export type ParcelRate = {
  objectId: string;
  carrier: string;
  service: string;
  pricePence: number;
  estimatedDays: number | null;
  allowedCarrier: boolean;
  withinAllowance: boolean;
  autoPick: boolean;
  /** Seller charge for this option. 0 unless a bigger package is above the allowance. */
  extraPence: number;
};

export type ParcelRates = {
  parcelIndex: number;
  size: SizeClass;
  weightGrams: number;
  alreadyBought: boolean;
  rates: ParcelRate[];
};

export function toParcelRates(params: {
  rates: ShippoRate[];
  service: DeliveryService;
  quotedCourierCostPence: number;
  asPlanned?: boolean;
  chargeSellerExtra?: boolean;
}): ParcelRate[] {
  const inputs = params.rates.map(mapShippoRate);
  const chosen = chooseRate({
    rates: inputs,
    service: params.service,
    quotedCourierCostPence: params.quotedCourierCostPence,
    ignoreAllowance: params.asPlanned,
  });
  const autoPickId = chosen.ok ? chosen.rate.objectId : null;
  const sorted = inputs
    .flatMap((rate): ParcelRate[] => {
      const pricePence = poundsToPence(rate.amount);
      if (pricePence == null) return [];
      return [
        {
          objectId: rate.objectId,
          carrier: rate.carrier,
          service: rate.service ?? "Service",
          pricePence,
          estimatedDays: rate.estimatedDays,
          allowedCarrier: isAllowedCarrier(rate.carrier),
          withinAllowance:
            rate.objectId === autoPickId ||
            isWithinAllowance(pricePence, params.quotedCourierCostPence),
          autoPick: rate.objectId === autoPickId,
          extraPence: params.chargeSellerExtra
            ? extraPence({
                asPlanned: Boolean(params.asPlanned),
                labelPricePence: pricePence,
                quotedCourierCostPence: params.quotedCourierCostPence,
              })
            : 0,
        },
      ];
    })
    .sort((a, b) => a.pricePence - b.pricePence);
  const shown = sorted.slice(0, PARCEL_RATE_LIMIT);
  const hidden = sorted.slice(PARCEL_RATE_LIMIT).find((rate) => rate.autoPick);
  if (hidden) shown[PARCEL_RATE_LIMIT - 1] = hidden;
  return shown;
}

/** Courier options per parcel, using packed parcels when the order is packed. */
export async function quoteParcelRates(
  supabase: SupabaseClient,
  orderId: string,
  deps?: { createShipment?: typeof createShipment },
): Promise<{ parcels: ParcelRates[] }> {
  const create = deps?.createShipment ?? createShipment;
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, business_id, status, delivery_method, delivery_service, delivery_parcels, delivery_courier_cost_pence, packed_at, packed_parcels, shipping_address, customers(name)",
    )
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!order) throw new DispatchPrepError("Order not found");
  if (order.delivery_method !== "delivery") {
    throw new DispatchPrepError("Only delivery orders can buy shipping labels.");
  }
  if (order.status !== ORDER_STATUS.PAID) {
    throw new DispatchPrepError(
      `Cannot get shipping rates for an order in status ${order.status}`,
    );
  }

  let parcels;
  if (typeof order.packed_at === "string" && order.packed_at.trim()) {
    const packed = validateSellerParcels(order.packed_parcels);
    if (!packed.ok) throw new DispatchPrepError(packed.error);
    parcels = packed.parcels;
  } else {
    parcels = parcelsFromQuote(order.delivery_parcels);
    if (!parcels) {
      throw new DispatchPrepError("This order has no quoted parcels.");
    }
  }

  const addresses = await loadValidatedShipAddresses(supabase, {
    business_id: order.business_id as string,
    shipping_address: order.shipping_address,
    customers: (order as { customers?: unknown }).customers,
  });
  const service = parseDeliveryService(order.delivery_service);
  const sellerLang = await getBusinessSellerLanguage(
    supabase,
    order.business_id as string,
  );
  const quotedCosts = quotedCourierCostsForParcels({
    packedParcels: parcels,
    quotedParcels: order.delivery_parcels,
    service,
    orderCourierCostPence:
      typeof order.delivery_courier_cost_pence === "number"
        ? order.delivery_courier_cost_pence
        : 0,
  });

  const { data: bought, error: boughtError } = await supabase
    .from("order_shipments")
    .select("parcel_index")
    .eq("order_id", orderId);
  if (boughtError) throw new Error(boughtError.message);
  const boughtIndexes = new Set((bought ?? []).map((row) => row.parcel_index));

  const planned = parcelsFromQuote(order.delivery_parcels);
  const chargeSellerExtra = await sellerExtraChargeEnabled(supabase, orderId);
  const quoted = await Promise.all(
    parcels.map(async (parcel, parcelIndex): Promise<ParcelRates> => {
      const base = {
        parcelIndex,
        size: parcel.size,
        weightGrams: parcel.weightGrams,
      };
      if (boughtIndexes.has(parcelIndex)) {
        return { ...base, alreadyBought: true, rates: [] };
      }
      let shipment;
      try {
        shipment = await create({
          addressFrom: addresses.addressFrom,
          addressTo: addresses.addressTo,
          weightGrams: parcel.weightGrams,
          dimensions: SIZE_CLASS_CM[parcel.size],
          metadata: parcelShipmentTag(orderId, parcelIndex),
        });
      } catch (error) {
        if (error instanceof ShippoClientError) {
          throw noCourierQuoteError({
            size: parcel.size,
            weightGrams: parcel.weightGrams,
            lang: sellerLang ?? "en",
            status: error.status,
            shippoMessages: error.shippoMessages?.length
              ? error.shippoMessages
              : [error.message],
          });
        }
        throw error;
      }
      const rates = toParcelRates({
        rates: shipment.rates ?? [],
        service,
        quotedCourierCostPence: quotedCosts[parcelIndex] ?? 0,
        asPlanned:
          planned?.length === parcels.length &&
          isParcelAsPlanned(parcel, planned[parcelIndex]),
        chargeSellerExtra,
      });
      if (!shipment.object_id || rates.length === 0) {
        throw noCourierQuoteError({
          size: parcel.size,
          weightGrams: parcel.weightGrams,
          lang: sellerLang ?? "en",
          shippoMessages: shippoQuoteMessageTexts(shipment),
        });
      }
      return { ...base, alreadyBought: false, rates };
    }),
  );
  return { parcels: quoted };
}
