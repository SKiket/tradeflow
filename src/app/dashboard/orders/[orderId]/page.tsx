import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { StatusBadge } from "@/components/orders/status-badge";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { isOpenDisputeStatus } from "@/lib/disputes/constants";
import { t } from "@/lib/i18n";
import { collectBadge, deliveryBadge } from "@/lib/orders/collect-badge";
import {
  collectDetailsFromRow,
  sellerCollectToldLine,
} from "@/lib/orders/collect-details";
import {
  collectByOrNull,
  formatCollectBy,
  showCollectByDate,
} from "@/lib/orders/collect-window";
import { isCollectByPassed } from "@/lib/orders/collection-reminders";
import {
  deliveryMethodLabel,
  deliveryServiceLabel,
  isMissingColumnError,
} from "@/lib/orders/delivery-options";
import {
  formatDispatchByDate,
  londonClock,
} from "@/lib/orders/delivery-estimate";
import {
  formatParcelBreakdown,
  parseStoredParcels,
} from "@/lib/orders/parcel-packing";
import { formatLabelPence, labelCopy } from "@/lib/orders/label-copy";
import { packCopy, resolvePackLang } from "@/lib/orders/pack-copy";
import { parcelsFromQuote } from "@/lib/orders/pack-order";
import {
  formatDateTime,
  formatPence,
  statusLabel,
  unwrapRelation,
} from "@/lib/orders/display";
import {
  resolveReturnsLang,
  returnsCopy,
} from "@/lib/returns/returns-copy";
import { returnSlipUrl, trackingUrl as buyerTrackingUrl } from "@/lib/storefront/url";
import { loadTrackingToken } from "@/lib/tracking/token";

import { requireSeller } from "../../require-seller";
import { CollectOverdueBanner } from "./collect-overdue-banner";
import {
  CollectAgreeCard,
  CollectProposalCard,
} from "./collect-proposal-card";
import { OrderActions } from "./order-actions";
import { PackingCard } from "./packing-card";
import { ShippingCard, type ShippingParcel } from "./shipping-card";

function shippingLines(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const address = value as Record<string, unknown>;
  return ["line1", "line2", "city", "postcode", "country"]
    .map((key) => address[key])
    .filter((line): line is string => typeof line === "string" && line.trim().length > 0)
    .map((line) => line.trim());
}

interface OrderDetailPageProps {
  params: Promise<{ orderId: string }>;
}

type VariantJoin = {
  label: string | null;
  track_inventory?: boolean | null;
  products: { name: string } | { name: string }[] | null;
} | null;

export default async function OrderDetailPage({ params }: OrderDetailPageProps) {
  const { orderId } = await params;
  const { supabase, businessId } = await requireSeller();

  const orderSelectWithPacked =
    "id, order_ref, status, dispute_status, total_pence, delivery_method, delivery_service, delivery_fee_pence, delivery_courier_cost_pence, delivery_parcels, packed_at, packed_parcels, dispatch_by, estimated_delivery_from, estimated_delivery_to, late_notice_at, refunded_amount_pence, application_fee_pence, seller_transfer_pence, pricing_config_id, stripe_payment_intent_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, tracking_status, tracking_updated_at, delivered_at, shipping_address, created_at, channel, customer_id, return_reason, return_reason_detail, return_notes, return_auto_approved, return_restocked, payment_reminder_12h_outcome, payment_reminder_23h_outcome, customers(id, phone_e164, name)";
  const orderSelectWithPackedNoLate =
    "id, order_ref, status, dispute_status, total_pence, delivery_method, delivery_service, delivery_fee_pence, delivery_courier_cost_pence, delivery_parcels, packed_at, packed_parcels, dispatch_by, estimated_delivery_from, estimated_delivery_to, refunded_amount_pence, application_fee_pence, seller_transfer_pence, pricing_config_id, stripe_payment_intent_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, tracking_status, tracking_updated_at, delivered_at, shipping_address, created_at, channel, customer_id, return_reason, return_reason_detail, return_notes, return_auto_approved, return_restocked, payment_reminder_12h_outcome, payment_reminder_23h_outcome, customers(id, phone_e164, name)";
  const orderSelectWithParcels =
    "id, order_ref, status, dispute_status, total_pence, delivery_method, delivery_service, delivery_fee_pence, delivery_courier_cost_pence, delivery_parcels, dispatch_by, estimated_delivery_from, estimated_delivery_to, refunded_amount_pence, application_fee_pence, seller_transfer_pence, pricing_config_id, stripe_payment_intent_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, tracking_status, tracking_updated_at, delivered_at, shipping_address, created_at, channel, customer_id, return_reason, return_reason_detail, return_notes, return_auto_approved, return_restocked, payment_reminder_12h_outcome, payment_reminder_23h_outcome, customers(id, phone_e164, name)";
  const orderSelectWithParcelsNoService =
    "id, order_ref, status, dispute_status, total_pence, delivery_method, delivery_fee_pence, delivery_courier_cost_pence, delivery_parcels, dispatch_by, estimated_delivery_from, estimated_delivery_to, refunded_amount_pence, application_fee_pence, seller_transfer_pence, pricing_config_id, stripe_payment_intent_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, tracking_status, tracking_updated_at, delivered_at, shipping_address, created_at, channel, customer_id, return_reason, return_reason_detail, return_notes, return_auto_approved, return_restocked, payment_reminder_12h_outcome, payment_reminder_23h_outcome, customers(id, phone_e164, name)";
  const orderSelectParcelsOnly =
    "id, order_ref, status, dispute_status, total_pence, delivery_method, delivery_fee_pence, delivery_courier_cost_pence, delivery_parcels, refunded_amount_pence, application_fee_pence, seller_transfer_pence, pricing_config_id, stripe_payment_intent_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, tracking_status, tracking_updated_at, delivered_at, shipping_address, created_at, channel, customer_id, return_reason, return_reason_detail, return_notes, return_auto_approved, return_restocked, payment_reminder_12h_outcome, payment_reminder_23h_outcome, customers(id, phone_e164, name)";
  const orderSelectNoParcels =
    "id, order_ref, status, dispute_status, total_pence, delivery_method, delivery_fee_pence, delivery_courier_cost_pence, refunded_amount_pence, application_fee_pence, seller_transfer_pence, pricing_config_id, stripe_payment_intent_id, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, tracking_status, tracking_updated_at, delivered_at, shipping_address, created_at, channel, customer_id, return_reason, return_reason_detail, return_notes, return_auto_approved, return_restocked, payment_reminder_12h_outcome, payment_reminder_23h_outcome, customers(id, phone_e164, name)";

  let { data: order, error: orderError } = await supabase
    .from("orders")
    .select(orderSelectWithPacked)
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (orderError) {
    const noLateRetry = await supabase
      .from("orders")
      .select(orderSelectWithPackedNoLate)
      .eq("id", orderId)
      .eq("business_id", businessId)
      .maybeSingle();
    if (!noLateRetry.error) {
      order = noLateRetry.data as typeof order;
    } else {
    const packedRetry = await supabase
      .from("orders")
      .select(orderSelectWithParcels)
      .eq("id", orderId)
      .eq("business_id", businessId)
      .maybeSingle();
    if (!packedRetry.error) {
      order = packedRetry.data as typeof order;
    } else {
      const noServiceRetry = await supabase
        .from("orders")
        .select(orderSelectWithParcelsNoService)
        .eq("id", orderId)
        .eq("business_id", businessId)
        .maybeSingle();
      if (!noServiceRetry.error) {
        order = noServiceRetry.data as typeof order;
      } else {
        const parcelsRetry = await supabase
          .from("orders")
          .select(orderSelectParcelsOnly)
          .eq("id", orderId)
          .eq("business_id", businessId)
          .maybeSingle();
        if (!parcelsRetry.error) {
          order = parcelsRetry.data as typeof order;
        } else {
          const retry = await supabase
            .from("orders")
            .select(orderSelectNoParcels)
            .eq("id", orderId)
            .eq("business_id", businessId)
            .maybeSingle();
          order = retry.data as typeof order;
        }
      }
    }
    }
  }

  if (!order) notFound();

  const [
    { data: items },
    { data: history },
    { data: orderDisputes },
    { data: fraudWarnings },
    { data: shipmentRows },
    sellerLang,
  ] = await Promise.all([
      supabase
        .from("order_items")
        .select(
          "id, quantity, unit_price_pence, product_variants(label, track_inventory, products(name))",
        )
        .eq("order_id", orderId)
        .eq("business_id", businessId)
        .order("created_at", { ascending: true }),
      supabase
        .from("order_status_history")
        .select("id, from_status, to_status, changed_at")
        .eq("order_id", orderId)
        .eq("business_id", businessId)
        .order("changed_at", { ascending: true }),
      supabase
        .from("disputes")
        .select("id, status, evidence_due_by")
        .eq("order_id", orderId)
        .eq("business_id", businessId)
        .is("closed_at", null)
        .order("created_at", { ascending: false })
        .limit(1),
      supabase
        .from("fraud_warnings")
        .select("id, actionable, status")
        .eq("order_id", orderId)
        .eq("business_id", businessId)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .limit(1),
      supabase
        .from("order_shipments")
        .select("parcel_index, carrier, tracking_number, label_url, qr_code_url")
        .eq("order_id", orderId)
        .eq("business_id", businessId)
        .order("parcel_index", { ascending: true }),
      getBusinessSellerLanguage(supabase, businessId),
    ]);

  const returnsLang = resolveReturnsLang(sellerLang);
  const restockLabels = returnsCopy(returnsLang);
  const packLang = resolvePackLang(sellerLang);
  const packLabels = packCopy(packLang);
  let readyForCollectionAt: string | null = null;
  let readyForCollectionAvailable = false;
  let collectBy: string | null = null;
  let collectByAvailable = false;
  let collectProposedText: string | null = null;
  let collectProposedAt: string | null = null;
  let collectConfirmedAt: string | null = null;
  let collectAgreedText: string | null = null;
  let collectFlexible = false;
  let orderThreadId: string | null = null;
  const readyLookup = await supabase
    .from("orders")
    .select("ready_for_collection_at")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!readyLookup.error) {
    readyForCollectionAvailable = true;
    readyForCollectionAt =
      ((readyLookup.data as { ready_for_collection_at?: string | null } | null)
        ?.ready_for_collection_at as string | null) ?? null;
  } else if (
    !isMissingColumnError(readyLookup.error.message, "ready_for_collection_at")
  ) {
    console.error("[orders] ready_for_collection_at lookup failed", {
      orderId,
      error: readyLookup.error.message,
    });
  }
  const collectByLookup = await supabase
    .from("orders")
    .select("collect_by")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!collectByLookup.error) {
    collectByAvailable = true;
    collectBy = collectByOrNull(
      (collectByLookup.data as { collect_by?: unknown } | null)?.collect_by,
    );
  } else if (!isMissingColumnError(collectByLookup.error.message, "collect_by")) {
    console.error("[orders] collect_by lookup failed", {
      orderId,
      error: collectByLookup.error.message,
    });
  }
  let proposalLookup = await supabase
    .from("orders")
    .select(
      "thread_id, collect_proposed_text, collect_proposed_at, collect_confirmed_at, collect_agreed_text",
    )
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (
    proposalLookup.error &&
    isMissingColumnError(proposalLookup.error.message, "collect_agreed_text")
  ) {
    proposalLookup = await supabase
      .from("orders")
      .select(
        "thread_id, collect_proposed_text, collect_proposed_at, collect_confirmed_at",
      )
      .eq("id", orderId)
      .eq("business_id", businessId)
      .maybeSingle();
  }
  if (!proposalLookup.error) {
    const row = proposalLookup.data as {
      thread_id?: string | null;
      collect_proposed_text?: string | null;
      collect_proposed_at?: string | null;
      collect_confirmed_at?: string | null;
      collect_agreed_text?: string | null;
    } | null;
    orderThreadId =
      typeof row?.thread_id === "string" && row.thread_id.trim()
        ? row.thread_id
        : null;
    collectProposedText =
      typeof row?.collect_proposed_text === "string" &&
      row.collect_proposed_text.trim()
        ? row.collect_proposed_text.trim()
        : null;
    collectProposedAt =
      typeof row?.collect_proposed_at === "string"
        ? row.collect_proposed_at
        : null;
    collectConfirmedAt =
      typeof row?.collect_confirmed_at === "string"
        ? row.collect_confirmed_at
        : null;
    collectAgreedText =
      typeof row?.collect_agreed_text === "string" &&
      row.collect_agreed_text.trim()
        ? row.collect_agreed_text.trim()
        : null;
  } else if (
    !isMissingColumnError(proposalLookup.error.message, "collect_proposed_text")
  ) {
    console.error("[orders] collect proposal lookup failed", {
      orderId,
      error: proposalLookup.error.message,
    });
  }
  const flexibleLookup = await supabase
    .from("businesses")
    .select("collect_flexible")
    .eq("id", businessId)
    .maybeSingle();
  if (!flexibleLookup.error) {
    collectFlexible = flexibleLookup.data?.collect_flexible === true;
  } else if (
    !isMissingColumnError(flexibleLookup.error.message, "collect_flexible")
  ) {
    console.error("[orders] collect_flexible lookup failed", {
      orderId,
      error: flexibleLookup.error.message,
    });
  }
  let extraCostPence = 0;
  let extraRecoveredPence = 0;
  const extraLookup = await supabase
    .from("orders")
    .select("seller_extra_label_cost_pence, seller_extra_recovered_pence")
    .eq("id", orderId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!extraLookup.error && extraLookup.data) {
    extraCostPence =
      typeof extraLookup.data.seller_extra_label_cost_pence === "number"
        ? extraLookup.data.seller_extra_label_cost_pence
        : 0;
    extraRecoveredPence =
      typeof extraLookup.data.seller_extra_recovered_pence === "number"
        ? extraLookup.data.seller_extra_recovered_pence
        : 0;
  }
  let collectDetails = collectDetailsFromRow(null);
  if (order.delivery_method === "collect") {
    const collectLookup = await supabase
      .from("businesses")
      .select("collect_address, collect_hours, collect_instructions")
      .eq("id", businessId)
      .maybeSingle();
    if (!collectLookup.error) {
      collectDetails = collectDetailsFromRow(collectLookup.data);
    }
  }
  const quotedParcels =
    parcelsFromQuote(
      (order as { delivery_parcels?: unknown }).delivery_parcels,
    ) ?? [];
  const packedParcels = parcelsFromQuote(
    (order as { packed_parcels?: unknown }).packed_parcels,
  );
  const packedAt =
    typeof (order as { packed_at?: unknown }).packed_at === "string" &&
    String((order as { packed_at: string }).packed_at).trim()
      ? String((order as { packed_at: string }).packed_at)
      : null;
  const packedOnLabel = packedAt
    ? packLabels.packedOn(
        new Intl.DateTimeFormat(packLang === "fr" ? "fr-FR" : "en-GB", {
          timeZone: "Europe/London",
          day: "numeric",
          month: "short",
          year: "numeric",
        }).format(new Date(packedAt)),
      )
    : null;
  const showPacking =
    order.delivery_method === "delivery" &&
    (order.status as string) === "PAID";
  const shippingParcels: ShippingParcel[] = (shipmentRows ?? []).map((row) => ({
    parcelIndex: Number(row.parcel_index ?? 0),
    carrier: String(row.carrier ?? "Courier"),
    trackingNumber: String(row.tracking_number ?? ""),
    labelUrl: typeof row.label_url === "string" ? row.label_url : null,
    qrCodeUrl: typeof row.qr_code_url === "string" ? row.qr_code_url : null,
  }));
  const showShipping =
    shippingParcels.length > 0 &&
    ((order.status as string) === "DISPATCHED" ||
      (order.status as string) === "DELIVERED" ||
      Boolean(packedAt));

  const openDispute = (orderDisputes ?? []).find((d) =>
    isOpenDisputeStatus(d.status as string),
  );

  const customer = unwrapRelation(
    order.customers as
      | { id: string; phone_e164: string; name: string | null }
      | { id: string; phone_e164: string; name: string | null }[]
      | null,
  );
  const customerId =
    customer?.id ??
    ((order.customer_id as string | null) ?? null);

  const shipping = shippingLines(order.shipping_address);

  const lines = (items ?? []).map((item) => {
    const variant = unwrapRelation(item.product_variants as VariantJoin | VariantJoin[]);
    const product = unwrapRelation(variant?.products);
    return {
      id: item.id as string,
      productName: product?.name ?? "Item",
      variantLabel: variant?.label ?? null,
      quantity: item.quantity as number,
      unitPricePence: item.unit_price_pence as number,
      trackInventory: Boolean(variant?.track_inventory),
    };
  });
  const hasTrackedInventory = lines.some((line) => line.trackInventory);
  const returnRestocked =
    typeof order.return_restocked === "boolean"
      ? (order.return_restocked as boolean)
      : null;

  const trackingToken = await loadTrackingToken(supabase, order.id as string);
  const trackingUrl = buyerTrackingUrl(order.order_ref as string, trackingToken);
  const slipUrl = returnSlipUrl(order.order_ref as string, trackingToken);
  const trackingStatus = (order.tracking_status as string | null) ?? null;
  const deliveryIssue =
    trackingStatus === "RETURNED"
      ? "returned to sender"
      : trackingStatus === "FAILURE"
        ? "delivery failed"
        : null;

  return (
    <div className="mx-auto max-w-3xl space-y-8 text-[var(--tf-text-primary)]">
      <div>
        <Link
          href="/dashboard/orders"
          className="inline-flex items-center gap-1 text-sm text-[var(--tf-text-secondary)] hover:text-[var(--tf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
        >
          <ArrowLeft className="size-4" />
          Back to orders
        </Link>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">
            {order.order_ref as string}
          </h1>
          <StatusBadge
            status={order.status as string}
            collect={
              collectBadge({
                deliveryMethod: order.delivery_method as string | null,
                status: order.status as string,
                readyForCollectionAt,
                lang: packLang,
              }) ??
              deliveryBadge({
                deliveryMethod: order.delivery_method as string | null,
                status: order.status as string,
                packedAt,
                lang: packLang,
              })
            }
          />
          {showCollectByDate({
            deliveryMethod: order.delivery_method as string | null,
            readyForCollectionAt,
            collectBy,
          }) ? (
            <span
              className="text-sm text-[var(--tf-text-secondary)]"
              data-tf-collect-by
            >
              {t("collect.collect_by", packLang, {
                date: formatCollectBy(collectBy as string, packLang),
              })}
            </span>
          ) : null}
          {packedAt ? (
            <span
              className="inline-flex items-center rounded-full border border-tradeflow-status-success-border bg-tradeflow-status-success px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-tradeflow-status-success-text whitespace-nowrap"
              data-tf-packed-badge
            >
              {packLabels.packed}
            </span>
          ) : null}
          {order.delivery_method === "delivery" ? (
            <p className="w-full text-sm text-[var(--tf-text-secondary)]">
              Delivery:{" "}
              {deliveryServiceLabel(
                (order as { delivery_service?: string | null }).delivery_service,
                "en",
              )}
            </p>
          ) : null}
          {order.delivery_method === "delivery" &&
          typeof (order as { dispatch_by?: unknown }).dispatch_by === "string" &&
          String((order as { dispatch_by: string }).dispatch_by).trim() ? (
            <p className="w-full text-sm text-[var(--tf-text-secondary)]">
              Dispatch by:{" "}
              {formatDispatchByDate(
                String((order as { dispatch_by: string }).dispatch_by).slice(
                  0,
                  10,
                ),
                returnsLang,
              )}
            </p>
          ) : null}
          {typeof (order as { late_notice_at?: unknown }).late_notice_at ===
            "string" &&
          String((order as { late_notice_at: string }).late_notice_at).trim() ? (
            <p className="w-full text-sm text-[var(--tf-text-secondary)]">
              Buyer was told about the delay on{" "}
              {formatDispatchByDate(
                londonClock(
                  new Date(
                    String(
                      (order as { late_notice_at: string }).late_notice_at,
                    ),
                  ),
                ).ymd,
                returnsLang,
              )}
            </p>
          ) : null}
          {order.return_auto_approved ? (
            <span className="rounded-full border border-tradeflow-status-info-border bg-tradeflow-status-info px-2.5 py-1 text-xs font-medium text-tradeflow-status-info-text">
              Auto-approved — statutory cooling-off right
            </span>
          ) : null}
        </div>
        {openDispute ? (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text"
          >
            This order has an open payment dispute
            {openDispute.evidence_due_by
              ? ` — evidence due ${formatDateTime(openDispute.evidence_due_by as string)}`
              : ""}
            .{" "}
            <Link
              href={`/dashboard/disputes/${openDispute.id}`}
              className="font-medium text-[var(--copalla-navy)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
            >
              Review dispute
            </Link>
            . Refunding while a dispute is open is not offered — Stripe blocks
            it and it risks paying twice.
          </p>
        ) : null}
        {(order.payment_reminder_12h_outcome === "failed" ||
          order.payment_reminder_23h_outcome === "failed") &&
        (order.status as string) === "AWAITING_PAYMENT" ? (
          <p
            role="status"
            className="mt-3 rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text"
          >
            Payment reminder could not be delivered to the buyer after several
            tries. You may want to follow up another way or resend a payment
            link.
          </p>
        ) : null}
        {(fraudWarnings ?? [])[0] ? (
          <div
            role="status"
            className="mt-3 rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text"
          >
            {(fraudWarnings ?? [])[0]!.actionable ? (
              <>
                <p className="font-medium">Early fraud warning</p>
                <p className="mt-1 text-[var(--tf-text-primary)]">
                  The card network flagged this payment as possibly fraudulent.
                  Refunding now usually avoids a £20 dispute fee and a lost
                  sale. If you have already dispatched the goods and have proof
                  of delivery, you may prefer to keep the order. Use Refund
                  below — nothing is refunded automatically.
                </p>
              </>
            ) : (
              <p>
                An early fraud warning was recorded for this payment
                (information only — not marked actionable).
              </p>
            )}
          </div>
        ) : null}
        {deliveryIssue ? (
          <p className="mt-3 rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text">
            Delivery problem — carrier reports {deliveryIssue}
            {order.tracking_updated_at
              ? ` · updated ${formatDateTime(order.tracking_updated_at as string)}`
              : ""}
          </p>
        ) : null}
        <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
          Placed {formatDateTime(order.created_at as string)}
          {order.channel ? ` · ${order.channel}` : ""}
        </p>
        <p className="mt-3">
          <a
            href={trackingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-medium text-[var(--copalla-navy)] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
          >
            Buyer tracking page
          </a>
            <span className="mt-1 block break-all text-xs text-[var(--tf-text-muted)]">
            {trackingUrl}
          </span>
        </p>
        {(order.dispatch_carrier || order.dispatch_tracking_number) && (
          <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
            {order.dispatch_carrier ? String(order.dispatch_carrier) : "Shipped"}
            {order.dispatch_tracking_number
              ? ` · ${String(order.dispatch_tracking_number)}`
              : ""}
          </p>
        )}
        {typeof order.dispatch_label_url === "string" &&
          order.dispatch_label_url.trim() &&
          shippingParcels.length === 0 && (
            <p className="mt-3">
              <a
                href={order.dispatch_label_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-lg border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-1.5 text-sm font-medium text-[var(--copalla-navy)] hover:bg-[var(--tf-bg-page)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
              >
                View shipping label
              </a>
            </p>
          )}
      </div>

      {showPacking ? (
        <PackingCard
          orderId={order.id as string}
          lang={packLang}
          quotedParcels={quotedParcels}
          packedAt={packedAt}
          packedParcels={packedParcels}
          packedOnLabel={packedOnLabel}
        />
      ) : null}

      {showShipping ? (
        <ShippingCard lang={packLang} parcels={shippingParcels} />
      ) : null}

      {extraCostPence > 0 ? (
        <p className="text-sm text-[var(--tf-text-secondary)]">
          {labelCopy(packLang).extraDeducted(
            formatLabelPence(extraCostPence, packLang),
          )}
          {extraRecoveredPence < extraCostPence
            ? ` ${labelCopy(packLang).extraNotRecovered(
                formatLabelPence(extraCostPence - extraRecoveredPence, packLang),
              )}`
            : ""}
        </p>
      ) : null}

      {order.delivery_method === "collect" ? (
        <p
          className="text-sm text-[var(--tf-text-secondary)]"
          data-tf-collect-told
        >
          {sellerCollectToldLine(packLang, collectDetails)}
        </p>
      ) : null}

      {order.delivery_method === "collect" &&
      order.status === "PAID" &&
      readyForCollectionAt &&
      collectProposedText ? (
        <CollectProposalCard
          orderId={order.id as string}
          threadId={orderThreadId}
          text={
            collectConfirmedAt
              ? (collectAgreedText ?? collectProposedText)
              : collectProposedText
          }
          proposedAt={collectProposedAt}
          confirmed={Boolean(collectConfirmedAt)}
          lang={packLang}
        />
      ) : null}

      {order.delivery_method === "collect" &&
      order.status === "PAID" &&
      readyForCollectionAt &&
      collectConfirmedAt &&
      collectAgreedText &&
      !collectProposedText ? (
        <CollectProposalCard
          orderId={order.id as string}
          threadId={orderThreadId}
          text={collectAgreedText}
          proposedAt={null}
          confirmed
          lang={packLang}
        />
      ) : null}

      {order.delivery_method === "collect" &&
      order.status === "PAID" &&
      readyForCollectionAt &&
      collectFlexible &&
      !collectProposedText &&
      !collectConfirmedAt ? (
        <CollectAgreeCard orderId={order.id as string} lang={packLang} />
      ) : null}

      {order.delivery_method === "collect" &&
      order.status === "PAID" &&
      readyForCollectionAt &&
      collectBy &&
      isCollectByPassed(collectBy) ? (
        <CollectOverdueBanner
          orderId={order.id as string}
          collectBy={collectBy}
          amountPence={order.total_pence as number}
          lang={packLang}
        />
      ) : null}

      <OrderActions
        orderId={order.id as string}
        returnSlipUrl={slipUrl}
        status={order.status as string}
        totalPence={order.total_pence as number}
        refundedAmountPence={(order.refunded_amount_pence as number) ?? 0}
        hasPaymentIntent={Boolean(order.stripe_payment_intent_id)}
        disputeOpen={Boolean(openDispute)}
        returnReason={(order.return_reason as string | null) ?? null}
        returnReasonDetail={(order.return_reason_detail as string | null) ?? null}
        returnNotes={(order.return_notes as string | null) ?? null}
        returnAutoApproved={Boolean(order.return_auto_approved)}
        deliveryMethod={(order.delivery_method as string | null) ?? null}
        deliveredAt={(order.delivered_at as string | null) ?? null}
        readyForCollectionAt={readyForCollectionAt}
        readyForCollectionAvailable={readyForCollectionAvailable}
        collectByAvailable={collectByAvailable}
        lang={packLang}
        hasTrackedInventory={hasTrackedInventory}
        restockCopy={{
          addBackToStock: restockLabels.addBackToStock,
          addBackHelper: restockLabels.addBackHelper,
        }}
      />

      {returnRestocked !== null ? (
        <p
          className="text-sm text-[var(--tf-text-secondary)]"
          data-tf-returned-to-stock={returnRestocked ? "yes" : "no"}
        >
          {restockLabels.returnedToStock}:{" "}
          <span className="font-medium text-[var(--tf-text-primary)]">
            {returnRestocked
              ? restockLabels.returnedToStockYes
              : restockLabels.returnedToStockNo}
          </span>
        </p>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
          Customer
        </h2>
        <dl className="divide-y divide-[var(--tf-border)] rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)]">
          <div className="flex justify-between gap-4 px-4 py-3 text-sm">
            <dt className="text-[var(--tf-text-secondary)]">Phone</dt>
            <dd className="font-medium">
              {customerId && customer?.phone_e164 ? (
                <Link
                  href={`/dashboard/customers/${customerId}`}
                  className="text-[var(--copalla-navy)] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                >
                  {customer.phone_e164}
                </Link>
              ) : (
                (customer?.phone_e164 ?? "—")
              )}
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-4 py-3 text-sm">
            <dt className="text-[var(--tf-text-secondary)]">Name</dt>
            <dd className="font-medium">
              {customerId && customer?.name ? (
                <Link
                  href={`/dashboard/customers/${customerId}`}
                  className="text-[var(--copalla-navy)] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                >
                  {customer.name}
                </Link>
              ) : (
                (customer?.name ?? "—")
              )}
            </dd>
          </div>
          {customerId ? (
            <div className="px-4 py-3 text-sm">
              <Link
                href={`/dashboard/customers/${customerId}`}
                className="font-medium text-[var(--copalla-navy)] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
              >
                View customer profile
              </Link>
            </div>
          ) : null}
        </dl>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
          Delivery address
        </h2>
        {shipping.length === 0 ? (
          <p className="rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6 text-sm text-[var(--tf-text-secondary)]">
            No delivery address captured yet.
          </p>
        ) : (
          <address className="rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-3 text-sm not-italic leading-6">
            {shipping.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </address>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
          Items
        </h2>
        {lines.length === 0 ? (
          <p className="rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6 text-sm text-[var(--tf-text-secondary)]">
            No line items on this order.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)]">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--tf-border)] bg-[var(--tf-bg-page)] text-left text-xs font-medium uppercase tracking-wide text-[var(--tf-text-secondary)]">
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Variant</th>
                  <th className="px-4 py-3 text-right">Qty</th>
                  <th className="px-4 py-3 text-right">Price</th>
                  <th className="px-4 py-3 text-right">Line total</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.id} className="border-b border-[var(--tf-border)] last:border-b-0">
                    <td className="px-4 py-3 font-medium">{line.productName}</td>
                    <td className="px-4 py-3 text-[var(--tf-text-secondary)]">
                      {line.variantLabel ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {line.quantity}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {formatPence(line.unitPricePence)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">
                      {formatPence(line.unitPricePence * line.quantity)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-[var(--tf-border)] bg-[var(--tf-bg-page)]">
                  <td colSpan={4} className="px-4 py-3 text-right font-medium">
                    Goods total
                  </td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">
                    {formatPence(order.total_pence as number)}
                  </td>
                </tr>
                {typeof order.delivery_method === "string" ||
                (typeof order.delivery_fee_pence === "number" &&
                  (order.delivery_fee_pence as number) > 0) ? (
                  <tr className="bg-[var(--tf-bg-page)]">
                    <td
                      colSpan={4}
                      className="px-4 py-2 text-right text-[var(--tf-text-secondary)]"
                    >
                      {deliveryMethodLabel(
                        order.delivery_method as string | null,
                        returnsLang,
                      )}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-[var(--tf-text-secondary)]">
                      {formatPence(
                        typeof order.delivery_fee_pence === "number"
                          ? (order.delivery_fee_pence as number)
                          : 0,
                      )}
                    </td>
                  </tr>
                ) : null}
                {order.delivery_method === "delivery"
                  ? (() => {
                      const breakdown = formatParcelBreakdown(
                        parseStoredParcels(
                          (order as { delivery_parcels?: unknown })
                            .delivery_parcels,
                        ) ?? [],
                        returnsLang,
                      );
                      if (!breakdown) return null;
                      return (
                        <tr className="bg-[var(--tf-bg-page)]">
                          <td
                            colSpan={5}
                            className="px-4 py-2 text-right text-sm text-[var(--tf-text-secondary)]"
                          >
                            {breakdown}
                          </td>
                        </tr>
                      );
                    })()
                  : null}
              </tfoot>
            </table>
          </div>
        )}
        {(() => {
          const total = order.total_pence as number;
          const deliveryFee =
            typeof order.delivery_fee_pence === "number"
              ? (order.delivery_fee_pence as number)
              : 0;
          const courierCost =
            typeof order.delivery_courier_cost_pence === "number"
              ? (order.delivery_courier_cost_pence as number)
              : 0;
          const fee =
            typeof order.application_fee_pence === "number"
              ? (order.application_fee_pence as number)
              : null;
          const sellerTransfer =
            typeof order.seller_transfer_pence === "number"
              ? (order.seller_transfer_pence as number)
              : null;
          const method =
            typeof order.delivery_method === "string"
              ? order.delivery_method
              : null;
          const paidViaJelillow = Boolean(order.stripe_payment_intent_id);
          if (paidViaJelillow && fee != null && fee >= 0) {
            // Step 32b: seller receives fixed transfer (goods − fee − free courier).
            // Legacy (no seller_transfer): old formula goods + delivery − fee.
            const receive =
              sellerTransfer != null
                ? sellerTransfer
                : Math.max(0, total + deliveryFee - fee);
            const deliveryToJelillow =
              method === "delivery" && deliveryFee > 0;
            const courierDeducted =
              method === "delivery" &&
              deliveryFee === 0 &&
              courierCost > 0;
            return (
              <div className="space-y-1 text-sm text-[var(--tf-text-secondary)]">
                <p>
                  Goods {formatPence(total)}
                  {method === "collect"
                    ? ", collection"
                    : method === "delivery" && deliveryFee > 0
                      ? `, delivery ${formatPence(deliveryFee)}`
                      : method === "delivery"
                        ? ", free delivery"
                        : ""}
                  , Jelillow fee {formatPence(fee)} (on goods only), you receive{" "}
                  {formatPence(receive)}.
                  {sellerTransfer == null
                    ? " Jelillow's fee is returned on refunds."
                    : ""}
                </p>
                {deliveryToJelillow ? (
                  <p className="text-[var(--tf-text-muted)]">
                    Delivery paid to Jelillow: {formatPence(deliveryFee)}
                  </p>
                ) : null}
                {courierDeducted ? (
                  <p className="text-[var(--tf-text-muted)]">
                    Delivery cost deducted from your payout:{" "}
                    {formatPence(courierCost)}
                  </p>
                ) : null}
              </div>
            );
          }
          if (!paidViaJelillow && (order.status as string) !== "AWAITING_PAYMENT") {
            return (
              <p className="text-sm text-[var(--tf-text-secondary)]">
                Order total {formatPence(total)}. No Jelillow order fee
                (not paid through Jelillow).
              </p>
            );
          }
          return null;
        })()}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
          Status history
        </h2>
        {(history ?? []).length === 0 ? (
          <p className="rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6 text-sm text-[var(--tf-text-secondary)]">
            No status changes recorded.
          </p>
        ) : (
          <ol className="divide-y divide-[var(--tf-border)] rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)]">
            {(history ?? []).map((entry) => (
              <li
                key={entry.id as string}
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <p>
                  {entry.from_status ? (
                    <>
                      <span className="text-[var(--tf-text-secondary)]">
                        {statusLabel(entry.from_status as string)}
                      </span>
                      {" → "}
                      <span className="font-medium">
                        {statusLabel(entry.to_status as string)}
                      </span>
                    </>
                  ) : (
                    <>
                      Created as{" "}
                      <span className="font-medium">
                        {statusLabel(entry.to_status as string)}
                      </span>
                    </>
                  )}
                </p>
                <time className="text-xs text-[var(--tf-text-muted)] whitespace-nowrap">
                  {formatDateTime(entry.changed_at as string)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
