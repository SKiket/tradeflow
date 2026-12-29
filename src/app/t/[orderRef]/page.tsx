import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { Check } from "lucide-react";

import { LegalFooter } from "@/components/brand/legal-footer";
import { tenantAccentStyle } from "@/lib/brand/accent";
import { resolveLang, type SupportedLang } from "@/lib/i18n";
import { t } from "@/lib/i18n";
import {
  formatDateTime,
  formatPence,
  statusLabel,
} from "@/lib/orders/display";
import { ORDER_STATUS } from "@/lib/orders/status";
import { resolveOgImageUrl, shareMetadata } from "@/lib/seo/open-graph";
import { returnSlipUrl, trackingUrl } from "@/lib/storefront/url";
import { waMeOrderHelpUrl } from "@/lib/storefront/whatsapp-order";
import { cn } from "@/lib/utils";
import {
  collectDetailsFromRow,
  showCollectDetailsCard,
} from "@/lib/orders/collect-details";
import {
  formatCollectBy,
  showCollectByDate,
} from "@/lib/orders/collect-window";
import {
  collectMilestoneSteps,
  collectStatusLine,
} from "@/lib/tracking/collect-tracking";
import {
  AFTER_DISPATCHED,
  DELIVERY_MILESTONES,
  deliveryStatusLine,
  milestoneStates,
  type MilestoneState,
} from "@/lib/tracking/delivery-tracking";
import { carrierTrackingUrl } from "@/lib/tracking/carrier";
import {
  carrierTrackingLabel,
  carrierTrackingToneClass,
  carrierTrackingUpdatedLabel,
  parseCarrierTrackingStatus,
} from "@/lib/tracking/carrier-status-copy";
import {
  fetchPublicTrackingOrder,
  type PublicTrackingOrder,
} from "@/lib/tracking/public-order";
import { hasTrackingAccess, trackingTokenParam } from "@/lib/tracking/token";
import {
  expectedDeliveryLine,
  londonClock,
  trackingShowsExpectedDelivery,
} from "@/lib/orders/delivery-estimate";
import {
  isLateUndispatched,
  runningLateLine,
} from "@/lib/orders/late-notice";
import { deliveryServiceLabel } from "@/lib/orders/delivery-options";

import { RequestReturnForm } from "./request-return-form";

export const dynamic = "force-dynamic";

interface TrackingPageProps {
  params: Promise<{ orderRef: string }>;
  searchParams: Promise<{ k?: string | string[] }>;
}

async function loadAuthorizedOrder({ params, searchParams }: TrackingPageProps) {
  const [{ orderRef }, query] = await Promise.all([params, searchParams]);
  const trackingToken = trackingTokenParam(query.k);
  const order = (await hasTrackingAccess(orderRef, trackingToken))
    ? await fetchPublicTrackingOrder(orderRef)
    : null;
  return { order, trackingToken };
}

const MILESTONE_DOT: Record<MilestoneState, string> = {
  done: "bg-[var(--copalla-navy)]",
  current:
    "bg-[var(--copalla-teal)] ring-4 ring-[color-mix(in_srgb,var(--copalla-teal)_25%,transparent)]",
  final: "bg-[var(--copalla-mint)]",
  todo: "bg-[var(--tf-border)]",
};

const MILESTONE_HINT: Record<MilestoneState, string> = {
  done: "done",
  current: "current",
  final: "done",
  todo: "to do",
};

export async function generateMetadata(
  props: TrackingPageProps,
): Promise<Metadata> {
  const { order, trackingToken } = await loadAuthorizedOrder(props);
  if (!order) {
    return { title: "Order not found" };
  }
  return shareMetadata({
    title: order.orderRef,
    description: "Track your order",
    url: trackingUrl(order.orderRef, trackingToken),
    imageUrl: resolveOgImageUrl(order.bannerUrl, order.logoUrl),
    imageAlt: "Jelillow",
  });
}

async function resolveTrackingLang(): Promise<SupportedLang> {
  const headerList = await headers();
  const accept = headerList.get("accept-language") ?? "";
  const first = accept.split(",")[0]?.trim() ?? "";
  return resolveLang(first);
}

export default async function TrackingPage(props: TrackingPageProps) {
  await connection();
  const [{ order, trackingToken }, lang] = await Promise.all([
    loadAuthorizedOrder(props),
    resolveTrackingLang(),
  ]);
  if (!order) notFound();

  return (
    <TrackingView order={order} lang={lang} trackingToken={trackingToken} />
  );
}

const RETURN_OPEN_STATUSES = new Set<string>([
  ORDER_STATUS.RETURN_REQUESTED,
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURN_DECLINED,
  ORDER_STATUS.RETURNED,
]);

function TrackingView({
  order,
  lang,
  trackingToken,
}: {
  order: PublicTrackingOrder;
  lang: SupportedLang;
  trackingToken: string;
}) {
  const refunded = order.refundedAmountPence > 0;
  const canRequestReturn = order.status === ORDER_STATUS.DELIVERED;
  const returnInProgress = RETURN_OPEN_STATUSES.has(order.status);
  const shopInitial =
    order.businessName.trim().slice(0, 1).toUpperCase() || "J";
  const shopHref = order.businessSlug
    ? `/s/${encodeURIComponent(order.businessSlug)}`
    : null;
  const helpUrl = order.whatsappPhoneE164
    ? waMeOrderHelpUrl(order.whatsappPhoneE164, order.orderRef)
    : null;
  const isCollect = order.deliveryMethod === "collect";
  const carrierStatus = order.carrierTrackingStatus;
  const showCarrierStatus =
    !isCollect &&
    Boolean(carrierStatus) &&
    AFTER_DISPATCHED.has(order.status);
  const collectSteps = isCollect
    ? collectMilestoneSteps(
        lang,
        order.status,
        order.readyForCollectionAt,
      )
    : null;
  const milestones =
    collectSteps ??
    DELIVERY_MILESTONES.map((step) => ({
      label: step.label,
      done: step.reached.has(order.status),
    }));
  const stepStates = milestoneStates(milestones.map((step) => step.done));
  const statusLine = isCollect
    ? collectStatusLine(lang, order.status, order.readyForCollectionAt)
    : deliveryStatusLine(lang, order.status);

  return (
    <div
      data-tf-surface="storefront"
      className="mx-auto min-h-full max-w-lg bg-[var(--tf-bg-page)] px-4 py-8 text-[var(--tf-text-primary)]"
      style={tenantAccentStyle(order.accentColor)}
    >
      <header className="flex items-start gap-3">
        {order.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={order.logoUrl}
            alt=""
            className="size-12 shrink-0 rounded-2xl object-cover ring-1 ring-[var(--tf-border)]"
          />
        ) : (
          <div
            aria-hidden
            className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--tenant-accent)_28%,white)] font-[family-name:var(--font-heading)] text-sm font-semibold text-[var(--tenant-accent-text)]"
          >
            {shopInitial}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="font-[family-name:var(--font-heading)] text-base font-semibold tracking-[-0.2px] text-[var(--tf-text-primary)]">
            {order.businessName}
          </p>
          {shopHref ? (
            <Link
              href={shopHref}
              className="mt-1 inline-flex text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
            >
              Back to shop
            </Link>
          ) : null}
          <h1 className="mt-3 font-sans text-2xl font-semibold tracking-tight tabular-nums">
            {order.orderRef}
          </h1>
          <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
            {statusLine} · placed {formatDateTime(order.createdAt)}
          </p>
          {order.deliveryMethod === "delivery" ? (
            <p
              className="mt-2 text-sm text-[var(--tf-text-secondary)]"
              data-tf-delivery-service
            >
              {t("tracking.delivery_service", lang, {
                service: deliveryServiceLabel(order.deliveryService, lang),
              })}
            </p>
          ) : null}
          {isLateUndispatched(
            {
              status: order.status,
              delivery_method: order.deliveryMethod,
              deleted_at: null,
              dispatch_by: order.dispatchBy,
            },
            londonClock(new Date()).ymd,
          ) &&
          order.estimatedDeliveryFrom &&
          order.estimatedDeliveryTo ? (
            <p
              className="mt-2 text-sm text-[var(--tf-text-secondary)]"
              data-tf-running-late
            >
              {runningLateLine(
                order.estimatedDeliveryFrom,
                order.estimatedDeliveryTo,
                lang,
              )}
            </p>
          ) : trackingShowsExpectedDelivery({
            deliveryMethod: order.deliveryMethod,
            status: order.status,
            estimatedFrom: order.estimatedDeliveryFrom,
            estimatedTo: order.estimatedDeliveryTo,
          }) ? (
            <p
              className="mt-2 text-sm text-[var(--tf-text-secondary)]"
              data-tf-expected-delivery
            >
              {expectedDeliveryLine(
                order.estimatedDeliveryFrom!,
                order.estimatedDeliveryTo!,
                lang,
              )}
            </p>
          ) : null}
          {showCarrierStatus && carrierStatus ? (
            <div
              className="mt-3"
              data-tf-carrier-tracking-status={carrierStatus}
            >
              <span
                className={cn(
                  "inline-flex max-w-full items-center rounded-full px-2.5 py-1 text-left text-[11px] font-bold tracking-wide",
                  carrierTrackingToneClass(carrierStatus),
                )}
              >
                {carrierTrackingLabel(carrierStatus, lang)}
              </span>
              {order.carrierTrackingUpdatedAt ? (
                <p className="mt-1.5 text-xs text-[var(--tf-text-muted)]">
                  {carrierTrackingUpdatedLabel(
                    order.carrierTrackingUpdatedAt,
                    lang,
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
          {!isCollect && order.parcels && order.parcels.length > 1 ? (
            <ul
              className="mt-2 space-y-1 text-sm text-[var(--tf-text-secondary)]"
              data-tf-parcel-list
            >
              {order.parcels.map((parcel) => {
                const parcelStatus = parseCarrierTrackingStatus(parcel.status);
                const statusText = parcelStatus
                  ? carrierTrackingLabel(parcelStatus, lang)
                  : t("tracking.parcel_status_unknown", lang);
                const line = t("tracking.parcel_line", lang, {
                  index: parcel.index,
                  total: order.parcels!.length,
                  carrier: parcel.carrier,
                  tracking: parcel.trackingNumber,
                  status: statusText,
                });
                const trackingUrl = carrierTrackingUrl(
                  parcel.carrier,
                  parcel.trackingNumber,
                );
                return (
                  <li key={`${parcel.index}-${parcel.trackingNumber}`}>
                    {trackingUrl ? (
                      <a
                        href={trackingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
                      >
                        {line}
                      </a>
                    ) : (
                      line
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </header>

      <ol
        className={
          isCollect
            ? "mt-8 grid grid-cols-3 gap-2"
            : "mt-8 grid grid-cols-4 gap-2"
        }
      >
        {milestones.map((step, index) => {
          const state = stepStates[index] ?? "todo";
          return (
            <li
              key={step.label}
              className="text-center"
              aria-current={state === "current" ? "step" : undefined}
            >
              <span
                aria-hidden
                className={`mx-auto flex size-5 items-center justify-center rounded-full ${MILESTONE_DOT[state]}`}
              >
                {state === "done" || state === "final" ? (
                  <Check
                    className="size-3 text-[var(--copalla-white)]"
                    strokeWidth={3}
                  />
                ) : null}
              </span>
              <p
                className={`mt-2 text-xs leading-4 sm:text-sm ${
                  state !== "todo"
                    ? "font-medium text-[var(--tf-text-primary)]"
                    : "text-[var(--tf-text-muted)]"
                }`}
              >
                {step.label}
                <span className="sr-only">{` (${MILESTONE_HINT[state]})`}</span>
              </p>
            </li>
          );
        })}
      </ol>

      <p className="mt-6 text-sm text-[var(--tf-text-secondary)]">
        {helpUrl ? (
          <a
            href={helpUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
          >
            Need help with this order?
          </a>
        ) : (
          <>
            Need help with this order?{" "}
            <a
              href="mailto:support@copalla.com"
              className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
            >
              support@copalla.com
            </a>
          </>
        )}
      </p>

      {isCollect ? (
        <section
          className="mt-8 rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 shadow-sm"
          data-tf-collect-in-person
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
            {t("checkout.shipping_collect", lang)}
          </p>
          <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
            {order.status === ORDER_STATUS.PAID ||
            order.status === ORDER_STATUS.DELIVERED
              ? collectStatusLine(
                  lang,
                  order.status,
                  order.readyForCollectionAt,
                )
              : t("tracking.ready_to_collect", lang)}
          </p>
          {order.status === ORDER_STATUS.PAID &&
          order.readyForCollectionAt &&
          order.collectFlexible &&
          !order.collectAgreedText ? (
            <p
              className="mt-3 text-sm text-[var(--tf-text-secondary)]"
              data-tf-collect-reply
            >
              {t("collect.reply_time_or_place", lang)}
            </p>
          ) : null}
          {showCollectDetailsCard({
            deliveryMethod: order.deliveryMethod,
            readyForCollectionAt: order.readyForCollectionAt,
            details: collectDetailsFromRow({
              collect_address: order.collectAddress,
              collect_hours: order.collectHours,
              collect_instructions: order.collectInstructions,
            }),
          }) ? (
            <div className="mt-3 space-y-1" data-tf-collect-details>
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
                {t("collect.details_heading", lang)}
              </p>
              {order.collectAddress ? (
                <p className="text-sm text-[var(--tf-text-primary)]">
                  {t("collect.from", lang, { address: order.collectAddress })}
                </p>
              ) : null}
              {order.collectHours ? (
                <p className="text-sm text-[var(--tf-text-primary)]">
                  {t("collect.hours", lang, { hours: order.collectHours })}
                </p>
              ) : null}
              {order.collectInstructions ? (
                <p className="text-sm text-[var(--tf-text-secondary)]">
                  {order.collectInstructions}
                </p>
              ) : null}
              {showCollectByDate({
                deliveryMethod: order.deliveryMethod,
                readyForCollectionAt: order.readyForCollectionAt,
                collectBy: order.collectBy,
              }) ? (
                <p
                  className="text-sm text-[var(--tf-text-primary)]"
                  data-tf-collect-by
                >
                  {t("collect.collect_by", lang, {
                    date: formatCollectBy(order.collectBy as string, lang),
                  })}
                </p>
              ) : null}
              {order.collectAgreedText ? (
                <p
                  className="text-sm text-[var(--tf-text-primary)]"
                  data-tf-collect-agreed
                >
                  {t("collect.agreed", lang, { text: order.collectAgreedText })}
                </p>
              ) : null}
            </div>
          ) : showCollectByDate({
              deliveryMethod: order.deliveryMethod,
              readyForCollectionAt: order.readyForCollectionAt,
              collectBy: order.collectBy,
            }) ? (
            <p
              className="mt-3 text-sm text-[var(--tf-text-primary)]"
              data-tf-collect-by
            >
              {t("collect.collect_by", lang, {
                date: formatCollectBy(order.collectBy as string, lang),
              })}
            </p>
          ) : null}
          {order.collectAgreedText &&
          !showCollectDetailsCard({
            deliveryMethod: order.deliveryMethod,
            readyForCollectionAt: order.readyForCollectionAt,
            details: collectDetailsFromRow({
              collect_address: order.collectAddress,
              collect_hours: order.collectHours,
              collect_instructions: order.collectInstructions,
            }),
          }) ? (
            <p
              className="mt-3 text-sm text-[var(--tf-text-primary)]"
              data-tf-collect-agreed
            >
              {t("collect.agreed", lang, { text: order.collectAgreedText })}
            </p>
          ) : null}
        </section>
      ) : order.shipment?.trackingNumber ? (
        <section className="mt-8 rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
            Tracking
          </p>
          {order.shipment.carrier ? (
            <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
              {order.shipment.carrier}
            </p>
          ) : null}
          {order.shipment.trackingUrl ? (
            <a
              href={order.shipment.trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 block break-all text-base font-semibold text-[var(--tf-text-primary)] underline underline-offset-4"
            >
              {order.shipment.trackingNumber}
            </a>
          ) : (
            <p className="mt-2 break-all text-base font-semibold">
              {order.shipment.trackingNumber}
            </p>
          )}
          {order.shipment.trackingUrl ? (
            <a
              href={order.shipment.trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="tf-storefront-cta mt-3 inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold"
            >
              Track with {order.shipment.carrier ?? "carrier"}
            </a>
          ) : null}
        </section>
      ) : null}

      <section className="mt-8">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
          Items
        </h2>
        {order.items.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
            No items on this order.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--tf-border)] rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)]">
            {order.items.map((item, index) => (
              <li
                key={`${item.productName}-${item.variantLabel ?? "default"}-${index}`}
                className="flex justify-between gap-3 px-4 py-3 text-sm"
              >
                <p>
                  <span className="font-medium">{item.productName}</span>
                  {item.variantLabel ? (
                    <span className="text-[var(--tf-text-secondary)]">
                      {" "}
                      ({item.variantLabel})
                    </span>
                  ) : null}
                </p>
                <p className="tabular-nums text-[var(--tf-text-secondary)]">
                  ×{item.quantity}
                </p>
              </li>
            ))}
          </ul>
        )}
        {order.deliveryMethod || order.deliveryFeePence > 0 ? (
          <div className="mt-3 space-y-1 text-right text-sm">
            <p className="text-[var(--tf-text-secondary)]">
              Goods {formatPence(order.totalPence)}
            </p>
            <p className="text-[var(--tf-text-secondary)]">
              {order.deliveryMethod === "collect"
                ? t("checkout.shipping_collect", lang)
                : order.deliveryFeePence === 0
                  ? t("checkout.shipping_free_delivery", lang)
                  : t("checkout.shipping_delivery", lang)}{" "}
              {formatPence(order.deliveryFeePence)}
            </p>
            <p className="font-semibold">
              Total{" "}
              {formatPence(order.totalPence + order.deliveryFeePence)}
            </p>
          </div>
        ) : (
          <p className="mt-3 text-right text-sm font-semibold">
            Total {formatPence(order.totalPence)}
          </p>
        )}
        {refunded ? (
          <p className="mt-1 text-right text-sm text-[var(--tf-text-secondary)]">
            Refunded {formatPence(order.refundedAmountPence)}
          </p>
        ) : null}
      </section>

      {canRequestReturn ? (
        <section className="mt-8 rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
            Request a return
          </h2>
          <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
            You arrange and pay return postage. The seller will review your
            request first.
          </p>
          <RequestReturnForm
            orderRef={order.orderRef}
            trackingToken={trackingToken}
          />
        </section>
      ) : null}

      {returnInProgress ? (
        <section className="mt-8 rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 shadow-sm">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
            Return
          </h2>
          <p className="mt-2 text-sm text-[var(--tf-text-primary)]">
            {statusLabel(order.status)}
          </p>
          {order.status === ORDER_STATUS.RETURN_APPROVED ||
          order.status === ORDER_STATUS.RETURNED ? (
            <a
              href={returnSlipUrl(order.orderRef, trackingToken)}
              className="tf-storefront-cta mt-3 inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold"
            >
              Print return slip
            </a>
          ) : null}
        </section>
      ) : null}

      <section className="mt-8">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
          Status timeline
        </h2>
        {order.history.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
            No status updates yet.
          </p>
        ) : (
          <ol className="mt-2 divide-y divide-[var(--tf-border)] rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)]">
            {order.history.map((event, index) => (
              <li
                key={`${event.status}-${event.at}-${index}`}
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <p className="font-medium">{statusLabel(event.status)}</p>
                <time className="text-xs text-[var(--tf-text-secondary)] whitespace-nowrap">
                  {formatDateTime(event.at)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </section>

      <LegalFooter className="mt-8 px-0" />
    </div>
  );
}
