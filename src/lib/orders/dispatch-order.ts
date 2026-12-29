import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { t } from "@/lib/i18n";
import { clearAutoLabelFailure } from "@/lib/orders/auto-label-failure";
import {
  isMissingColumnError,
  type DeliveryMethod,
} from "@/lib/orders/delivery-options";
import {
  collectDetailsFromRow,
  collectReadyMessage,
} from "@/lib/orders/collect-details";
import { readyForCollectionTemplate } from "@/lib/orders/collection-templates";
import {
  canShowReadyForCollectionButton,
  collectByIsoForReady,
} from "@/lib/orders/ready-for-collection";
import { ORDER_STATUS } from "@/lib/orders/status";
import { trackingUrl } from "@/lib/storefront/url";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadTrackingToken } from "@/lib/tracking/token";

interface OrderRow {
  id: string;
  order_ref: string;
  business_id: string;
  customer_id: string;
  thread_id: string | null;
  status: string;
  dispatch_tracking_number: string | null;
  dispatch_carrier: string | null;
  dispatch_label_url: string | null;
  shippo_shipment_id: string | null;
  shippo_transaction_id: string | null;
}

export type DispatchOrderOutcome =
  | {
      action: "dispatched";
      orderId: string;
      orderRef: string;
      outboundMessageId: string;
    }
  | { action: "already_dispatched"; orderId: string; orderRef: string }
  | { action: "invalid_status"; orderId: string; status: string };

export type DeliverOrderOutcome =
  | {
      action: "delivered";
      orderId: string;
      orderRef: string;
      outboundMessageId: string;
    }
  | { action: "already_delivered"; orderId: string; orderRef: string }
  | { action: "not_dispatched"; orderId: string; status: string }
  | { action: "invalid_status"; orderId: string; status: string };

export type CollectOrderOutcome =
  | {
      action: "collected";
      orderId: string;
      orderRef: string;
      outboundMessageId: string;
    }
  | { action: "already_collected"; orderId: string; orderRef: string }
  | { action: "not_collect_order"; orderId: string; deliveryMethod: string | null }
  | { action: "invalid_status"; orderId: string; status: string };

export type ReadyForCollectionOutcome =
  | {
      action: "ready";
      orderId: string;
      orderRef: string;
      outboundMessageId: string;
      readyForCollectionAt: string;
    }
  | {
      action: "already_ready";
      orderId: string;
      orderRef: string;
      readyForCollectionAt: string;
    }
  | { action: "not_collect_order"; orderId: string; deliveryMethod: string | null }
  | { action: "invalid_status"; orderId: string; status: string }
  | { action: "unavailable"; orderId: string };

const COLLECT_METHOD: DeliveryMethod = "collect";

export { canShowReadyForCollectionButton };

async function formatItemLines(
  supabase: SupabaseClient,
  orderId: string,
): Promise<string[]> {
  const { data: items } = await supabase
    .from("order_items")
    .select(
      "quantity, product_variants(label, products(name))",
    )
    .eq("order_id", orderId);

  return (items ?? []).map((item) => {
    const raw = item.product_variants as unknown;
    const variant = (Array.isArray(raw) ? raw[0] : raw) as {
      label: string | null;
      products: { name: string } | { name: string }[] | null;
    } | null;
    const productRaw = variant?.products;
    const product = Array.isArray(productRaw) ? productRaw[0] : productRaw;
    const name = product?.name ?? "Item";
    const label = variant?.label ? ` (${variant.label})` : "";
    return `• ${item.quantity}× ${name}${label}`;
  });
}

async function sendBuyerUpdate(params: {
  order: OrderRow;
  text: string;
  template?: {
    key: string;
    variables: Record<string, string>;
  };
}): Promise<string> {
  const admin = createAdminClient();
  const { data: customer } = await admin
    .from("customers")
    .select("phone_e164")
    .eq("id", params.order.customer_id)
    .maybeSingle();

  if (!customer?.phone_e164) {
    throw new Error("Buyer phone number not found");
  }

  const sent = await sendWhatsAppMessage({
    businessId: params.order.business_id,
    toPhoneE164: customer.phone_e164,
    text: params.text,
    threadId: params.order.thread_id,
    customerId: params.order.customer_id,
    supabase: admin,
    template: params.template,
  });
  return sent.messageId;
}

async function customerLang(
  customerId: string,
): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("customers")
    .select("preferred_language")
    .eq("id", customerId)
    .maybeSingle();
  return (data?.preferred_language as string | null) ?? null;
}

function buildDispatchMessage(
  orderRef: string,
  trackingToken: string,
  itemLines: string[],
  trackingNumber?: string,
  carrier?: string,
  lang?: string | null,
  parcels?: Array<{ carrier: string; trackingNumber: string }>,
): string {
  const lines = [
    t("dispatch.dispatched", lang, { orderRef }),
    "",
    ...itemLines,
  ];

  lines.push("");
  if (parcels && parcels.length > 1) {
    parcels.forEach((parcel, index) => {
      lines.push(
        t("dispatch.parcel_tracking", lang, {
          index: index + 1,
          total: parcels.length,
          carrier: parcel.carrier,
          trackingNumber: parcel.trackingNumber,
        }),
      );
    });
  } else {
    if (carrier) lines.push(t("dispatch.carrier", lang, { carrier }));
    if (trackingNumber) {
      lines.push(t("dispatch.tracking", lang, { trackingNumber }));
    }
  }
  lines.push(
    t("dispatch.track_order", lang, {
      url: trackingUrl(orderRef, trackingToken),
    }),
  );
  lines.push("", t("dispatch.on_its_way", lang));

  return lines.join("\n");
}

async function loadDispatchParcels(
  supabase: SupabaseClient,
  orderId: string,
): Promise<Array<{ carrier: string; trackingNumber: string }>> {
  const { data, error } = await supabase
    .from("order_shipments")
    .select("parcel_index, carrier, tracking_number")
    .eq("order_id", orderId)
    .order("parcel_index", { ascending: true });
  if (error || !data?.length) return [];
  return data
    .map((row) => ({
      carrier: String(row.carrier ?? "").trim() || "Carrier",
      trackingNumber: String(row.tracking_number ?? "").trim(),
    }))
    .filter((row) => row.trackingNumber);
}

export function buildDeliverMessage(
  orderRef: string,
  trackingToken: string,
  itemLines: string[],
  lang?: string | null,
): string {
  return [
    t("deliver.delivered", lang, { orderRef }),
    "",
    ...itemLines,
    "",
    t("deliver.enjoy", lang),
    "",
    t("deliver.track_manage", lang, {
      url: trackingUrl(orderRef, trackingToken),
    }),
  ].join("\n");
}

/**
 * Mark a PAID order DISPATCHED and notify the buyer.
 * Idempotent — safe to call more than once.
 */
export async function dispatchOrder(
  supabase: SupabaseClient,
  orderId: string,
  options: {
    trackingNumber: string;
    carrier: string;
    labelUrl?: string | null;
    shippoShipmentId?: string | null;
    shippoTransactionId?: string | null;
  },
): Promise<DispatchOrderOutcome> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, dispatch_tracking_number, dispatch_carrier",
    )
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!order) {
    throw new Error("ORDER_NOT_FOUND");
  }

  const row = order as OrderRow;

  if (row.status === ORDER_STATUS.DISPATCHED) {
    return {
      action: "already_dispatched",
      orderId,
      orderRef: row.order_ref,
    };
  }
  if (row.status === ORDER_STATUS.DELIVERED) {
    return {
      action: "already_dispatched",
      orderId,
      orderRef: row.order_ref,
    };
  }
  if (row.status !== ORDER_STATUS.PAID) {
    return { action: "invalid_status", orderId, status: row.status };
  }

  const trackingNumber = options.trackingNumber.trim();
  const carrier = options.carrier.trim();
  if (!trackingNumber) {
    throw new Error("A real tracking number is required to dispatch.");
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({
      status: ORDER_STATUS.DISPATCHED,
      dispatch_tracking_number: trackingNumber,
      dispatch_carrier: carrier || null,
      dispatch_label_url: options.labelUrl?.trim() || null,
      shippo_shipment_id: options.shippoShipmentId?.trim() || null,
      shippo_transaction_id: options.shippoTransactionId?.trim() || null,
    })
    .eq("id", orderId)
    .eq("status", ORDER_STATUS.PAID)
    .select("id")
    .maybeSingle();

  if (updateError) {
    throw new Error(updateError.message);
  }

  if (!updated) {
    const { data: current } = await supabase
      .from("orders")
      .select("status, order_ref")
      .eq("id", orderId)
      .maybeSingle();
    if (current?.status === ORDER_STATUS.DISPATCHED) {
      return {
        action: "already_dispatched",
        orderId,
        orderRef: current.order_ref as string,
      };
    }
    return {
      action: "invalid_status",
      orderId,
      status: current?.status ?? "unknown",
    };
  }

  await clearAutoLabelFailure(supabase, orderId);

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: row.business_id,
    from_status: ORDER_STATUS.PAID,
    to_status: ORDER_STATUS.DISPATCHED,
  });

  const itemLines = await formatItemLines(supabase, orderId);
  const lang = await customerLang(row.customer_id);
  const parcels = await loadDispatchParcels(supabase, orderId);
  const trackingToken = await loadTrackingToken(supabase, orderId);
  const message = buildDispatchMessage(
    row.order_ref,
    trackingToken,
    itemLines,
    trackingNumber,
    carrier || undefined,
    lang,
    parcels,
  );
  let outboundMessageId = "";
  try {
    outboundMessageId = await sendBuyerUpdate({
      order: row,
      text: message,
      template: {
        key: "order_dispatched",
        variables: {
          orderRef: row.order_ref,
          carrier: carrier || "carrier",
          trackingNumber,
          url: trackingUrl(row.order_ref, trackingToken),
        },
      },
    });
  } catch (error) {
    const sendError = error instanceof Error ? error.message : String(error);
    console.error("[dispatch] buyer WhatsApp failed after DISPATCHED", {
      orderId,
      message: sendError,
    });
    const admin = createAdminClient();
    const { data: inserted } = await admin
      .from("messages")
      .insert({
        business_id: row.business_id,
        customer_id: row.customer_id,
        channel: "whatsapp",
        direction: "outbound",
        normalised_text: message,
        thread_id: row.thread_id,
        raw_payload: {
          provider: "twilio",
          send_failed: true,
          error: sendError,
        },
      })
      .select("id")
      .maybeSingle();
    outboundMessageId = inserted?.id ?? "";
  }

  return {
    action: "dispatched",
    orderId,
    orderRef: row.order_ref,
    outboundMessageId,
  };
}

export interface DeliverOrderOptions {
  /** Event time from carrier; defaults to now. */
  deliveredAt?: Date;
}

/**
 * Mark a DISPATCHED order DELIVERED and notify the buyer.
 * Shared by the manual seller action and the Shippo track_updated webhook.
 * Rejects PAID orders that were never dispatched. Never revives
 * CANCELLED / REFUNDED / other non-DISPATCHED statuses. Idempotent: a
 * second call on an already-DELIVERED order does not re-notify.
 */
export async function deliverOrder(
  supabase: SupabaseClient,
  orderId: string,
  options?: DeliverOrderOptions,
): Promise<DeliverOrderOutcome> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status",
    )
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!order) {
    throw new Error("ORDER_NOT_FOUND");
  }

  const row = order as OrderRow;

  if (row.status === ORDER_STATUS.DELIVERED) {
    return {
      action: "already_delivered",
      orderId,
      orderRef: row.order_ref,
    };
  }
  if (row.status === ORDER_STATUS.PAID) {
    return { action: "not_dispatched", orderId, status: row.status };
  }
  if (row.status !== ORDER_STATUS.DISPATCHED) {
    return { action: "invalid_status", orderId, status: row.status };
  }

  const deliveredAtIso = (options?.deliveredAt ?? new Date()).toISOString();

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({
      status: ORDER_STATUS.DELIVERED,
      delivered_at: deliveredAtIso,
    })
    .eq("id", orderId)
    .eq("status", ORDER_STATUS.DISPATCHED)
    .select("id")
    .maybeSingle();

  if (updateError) {
    throw new Error(updateError.message);
  }

  if (!updated) {
    const { data: current } = await supabase
      .from("orders")
      .select("status, order_ref")
      .eq("id", orderId)
      .maybeSingle();
    if (current?.status === ORDER_STATUS.DELIVERED) {
      return {
        action: "already_delivered",
        orderId,
        orderRef: current.order_ref as string,
      };
    }
    if (current?.status === ORDER_STATUS.PAID) {
      return { action: "not_dispatched", orderId, status: current.status };
    }
    return {
      action: "invalid_status",
      orderId,
      status: current?.status ?? "unknown",
    };
  }

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: row.business_id,
    from_status: ORDER_STATUS.DISPATCHED,
    to_status: ORDER_STATUS.DELIVERED,
    changed_at: deliveredAtIso,
  });

  const itemLines = await formatItemLines(supabase, orderId);
  const lang = await customerLang(row.customer_id);
  const trackingToken = await loadTrackingToken(supabase, orderId);
  const message = buildDeliverMessage(
    row.order_ref,
    trackingToken,
    itemLines,
    lang,
  );

  let outboundMessageId = "";
  try {
    outboundMessageId = await sendBuyerUpdate({
      order: row,
      text: message,
      template: {
        key: "order_delivered",
        variables: {
          orderRef: row.order_ref,
          url: trackingUrl(row.order_ref, trackingToken),
        },
      },
    });
  } catch (error) {
    const sendError = error instanceof Error ? error.message : String(error);
    console.error("[deliver] buyer WhatsApp failed after DELIVERED", {
      orderId,
      message: sendError,
    });
    const admin = createAdminClient();
    const { data: inserted } = await admin
      .from("messages")
      .insert({
        business_id: row.business_id,
        customer_id: row.customer_id,
        channel: "whatsapp",
        direction: "outbound",
        normalised_text: message,
        thread_id: row.thread_id,
        raw_payload: {
          provider: "twilio",
          send_failed: true,
          error: sendError,
        },
      })
      .select("id")
      .maybeSingle();
    outboundMessageId = inserted?.id ?? "";
  }

  return {
    action: "delivered",
    orderId,
    orderRef: row.order_ref,
    outboundMessageId,
  };
}

/**
 * Mark a PAID collect-in-person order as DELIVERED and notify the buyer.
 * Idempotent: a second call on an already-collected order is a no-op.
 * Rejects non-collect orders and orders that are not PAID.
 */
export async function collectOrder(
  supabase: SupabaseClient,
  orderId: string,
): Promise<CollectOrderOutcome> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, delivery_method",
    )
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!order) {
    throw new Error("ORDER_NOT_FOUND");
  }

  const row = order as OrderRow & { delivery_method: string | null };
  const deliveryMethod = row.delivery_method?.trim() || null;

  if (deliveryMethod !== "collect") {
    return {
      action: "not_collect_order",
      orderId,
      deliveryMethod,
    };
  }

  if (row.status === ORDER_STATUS.DELIVERED) {
    return {
      action: "already_collected",
      orderId,
      orderRef: row.order_ref,
    };
  }

  if (row.status !== ORDER_STATUS.PAID) {
    return { action: "invalid_status", orderId, status: row.status };
  }

  const deliveredAtIso = new Date().toISOString();

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({
      status: ORDER_STATUS.DELIVERED,
      delivered_at: deliveredAtIso,
    })
    .eq("id", orderId)
    .eq("status", ORDER_STATUS.PAID)
    .eq("delivery_method", "collect")
    .select("id")
    .maybeSingle();

  if (updateError) {
    throw new Error(updateError.message);
  }

  if (!updated) {
    const { data: current } = await supabase
      .from("orders")
      .select("status, order_ref, delivery_method")
      .eq("id", orderId)
      .maybeSingle();
    if (
      current?.status === ORDER_STATUS.DELIVERED &&
      current.delivery_method === "collect"
    ) {
      return {
        action: "already_collected",
        orderId,
        orderRef: current.order_ref as string,
      };
    }
    if (current?.delivery_method !== "collect") {
      return {
        action: "not_collect_order",
        orderId,
        deliveryMethod: (current?.delivery_method as string | null) ?? null,
      };
    }
    return {
      action: "invalid_status",
      orderId,
      status: current?.status ?? "unknown",
    };
  }

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: row.business_id,
    from_status: ORDER_STATUS.PAID,
    to_status: ORDER_STATUS.DELIVERED,
    changed_at: deliveredAtIso,
  });

  const lang = await customerLang(row.customer_id);
  const url = trackingUrl(row.order_ref, await loadTrackingToken(supabase, orderId));
  const message = [
    t("collect.thanks", lang, { orderRef: row.order_ref }),
    t("dispatch.track_order", lang, { url }),
  ].join("\n");

  let outboundMessageId = "";
  try {
    outboundMessageId = await sendBuyerUpdate({
      order: row,
      text: message,
    });
  } catch (error) {
    const sendError = error instanceof Error ? error.message : String(error);
    console.error("[collect] buyer WhatsApp failed after collected", {
      orderId,
      message: sendError,
    });
    const admin = createAdminClient();
    const { data: inserted } = await admin
      .from("messages")
      .insert({
        business_id: row.business_id,
        customer_id: row.customer_id,
        channel: "whatsapp",
        direction: "outbound",
        normalised_text: message,
        thread_id: row.thread_id,
        raw_payload: {
          provider: "twilio",
          send_failed: true,
          error: sendError,
        },
      })
      .select("id")
      .maybeSingle();
    outboundMessageId = inserted?.id ?? "";
  }

  return {
    action: "collected",
    orderId,
    orderRef: row.order_ref,
    outboundMessageId,
  };
}

/**
 * Tell the buyer a PAID collect-in-person order is ready to collect.
 * Status stays PAID. Sends first; sets ready_for_collection_at only after send.
 * A second call is a no-op and does not send again.
 */
export async function markReadyForCollection(
  supabase: SupabaseClient,
  orderId: string,
): Promise<ReadyForCollectionOutcome> {
  const { data: order, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, ready_for_collection_at",
    )
    .eq("id", orderId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) {
    if (isMissingColumnError(error.message, "ready_for_collection_at")) {
      return { action: "unavailable", orderId };
    }
    throw new Error(error.message);
  }
  if (!order) {
    throw new Error("ORDER_NOT_FOUND");
  }

  const row = order as OrderRow & {
    delivery_method: string | null;
    ready_for_collection_at: string | null;
  };
  const deliveryMethod = row.delivery_method?.trim() || null;

  if (deliveryMethod !== COLLECT_METHOD) {
    return {
      action: "not_collect_order",
      orderId,
      deliveryMethod,
    };
  }

  if (row.status !== ORDER_STATUS.PAID) {
    return { action: "invalid_status", orderId, status: row.status };
  }

  if (row.ready_for_collection_at) {
    return {
      action: "already_ready",
      orderId,
      orderRef: row.order_ref,
      readyForCollectionAt: row.ready_for_collection_at,
    };
  }

  const lang = await customerLang(row.customer_id);
  let detailsLookup = await supabase
    .from("businesses")
    .select(
      "collect_address, collect_hours, collect_instructions, collect_flexible",
    )
    .eq("id", row.business_id)
    .maybeSingle();
  if (
    detailsLookup.error &&
    /collect_flexible/i.test(detailsLookup.error.message)
  ) {
    detailsLookup = await supabase
      .from("businesses")
      .select("collect_address, collect_hours, collect_instructions")
      .eq("id", row.business_id)
      .maybeSingle();
  }
  const details = detailsLookup.error
    ? collectDetailsFromRow(null)
    : collectDetailsFromRow(detailsLookup.data);
  const flexible =
    !detailsLookup.error &&
    (detailsLookup.data as { collect_flexible?: unknown } | null)
      ?.collect_flexible === true;
  const readyAt = new Date().toISOString();
  const collectBy = collectByIsoForReady(readyAt);
  const trackingToken = await loadTrackingToken(supabase, orderId);
  const message = collectReadyMessage(
    lang,
    row.order_ref,
    details,
    collectBy,
    flexible,
    trackingUrl(row.order_ref, trackingToken),
  );

  // message_templates is service-role only.
  const template = await readyForCollectionTemplate(createAdminClient(), {
    businessId: row.business_id,
    lang,
    orderRef: row.order_ref,
    url: trackingUrl(row.order_ref, trackingToken),
  });

  let outboundMessageId = "";
  try {
    outboundMessageId = await sendBuyerUpdate({
      order: row,
      text: message,
      template,
    });
  } catch (sendError) {
    const messageText =
      sendError instanceof Error ? sendError.message : String(sendError);
    throw new Error(messageText);
  }

  const readyUpdate = {
    ready_for_collection_at: readyAt,
    collect_by: collectBy,
  };
  let { data: updated, error: updateError } = await supabase
    .from("orders")
    .update(readyUpdate)
    .eq("id", orderId)
    .eq("status", ORDER_STATUS.PAID)
    .eq("delivery_method", COLLECT_METHOD)
    .is("ready_for_collection_at", null)
    .select("id, ready_for_collection_at")
    .maybeSingle();

  if (updateError && isMissingColumnError(updateError.message, "collect_by")) {
    const fallback = await supabase
      .from("orders")
      .update({ ready_for_collection_at: readyAt })
      .eq("id", orderId)
      .eq("status", ORDER_STATUS.PAID)
      .eq("delivery_method", COLLECT_METHOD)
      .is("ready_for_collection_at", null)
      .select("id, ready_for_collection_at")
      .maybeSingle();
    updated = fallback.data;
    updateError = fallback.error;
  }

  if (updateError) {
    if (isMissingColumnError(updateError.message, "ready_for_collection_at")) {
      return { action: "unavailable", orderId };
    }
    throw new Error(updateError.message);
  }

  if (!updated) {
    const { data: current } = await supabase
      .from("orders")
      .select("order_ref, ready_for_collection_at, status, delivery_method")
      .eq("id", orderId)
      .maybeSingle();
    if (current?.ready_for_collection_at) {
      return {
        action: "already_ready",
        orderId,
        orderRef: (current.order_ref as string) ?? row.order_ref,
        readyForCollectionAt: current.ready_for_collection_at as string,
      };
    }
    throw new Error("Could not record the ready-for-collection message");
  }

  return {
    action: "ready",
    orderId,
    orderRef: row.order_ref,
    outboundMessageId,
    readyForCollectionAt:
      (updated.ready_for_collection_at as string | null) ?? readyAt,
  };
}

/** Exposed for tests — exact message builder. */
export { buildDispatchMessage };
