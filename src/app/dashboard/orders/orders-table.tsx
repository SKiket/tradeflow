"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ClipboardList } from "lucide-react";

import { StatusBadge } from "@/components/orders/status-badge";
import { Input } from "@/components/ui/input";
import {
  collectBadge,
  collectTimeSuggestedBadge,
  deliveryBadge,
  orderTypeLabel,
} from "@/lib/orders/collect-badge";
import { formatDispatchByDate } from "@/lib/orders/delivery-estimate";
import {
  formatDateTime,
  formatPence,
  SELLER_STATUSES,
  statusLabel,
} from "@/lib/orders/display";
import { labelCopy, sellerLabelFailure } from "@/lib/orders/label-copy";
import { packCopy, type PackLang } from "@/lib/orders/pack-copy";

import { BuyAllLabels } from "./buy-all-labels";
import { MarkAllPacked } from "./mark-all-packed";
import { PrintAllLabels } from "./print-all-labels";
import {
  buildOrdersHref,
  ORDERS_PAGE_SIZE,
  parseOrdersPage,
  parseOrdersStatus,
  TO_PACK_FILTER,
} from "./orders-query";

export type OrderListRow = {
  id: string;
  order_ref: string;
  status: string;
  total_pence: number;
  created_at: string;
  customer_phone: string | null;
  customer_name: string | null;
  delivery_method: string | null;
  packed_at?: string | null;
  ready_for_collection_at?: string | null;
  collect_proposed_text?: string | null;
  collect_confirmed_at?: string | null;
};

export type ToPackListRow = {
  id: string;
  orderRef: string;
  dispatchBy: string | null;
  overdue: boolean;
  itemsSummary: string;
  labelAutoFailure?: string | null;
};

export { ORDERS_PAGE_SIZE, parseOrdersPage, parseOrdersStatus };

function PackedBadge({ lang }: { lang: PackLang }) {
  return (
    <span
      className="inline-flex items-center rounded-full border border-tradeflow-status-success-border bg-tradeflow-status-success px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-tradeflow-status-success-text whitespace-nowrap"
      data-tf-packed-badge
    >
      {packCopy(lang).packed}
    </span>
  );
}

function OrderStatusBadge({
  order,
  lang,
}: {
  order: OrderListRow;
  lang: PackLang;
}) {
  return (
    <StatusBadge
      status={order.status}
      collect={
        collectBadge({
          deliveryMethod: order.delivery_method,
          status: order.status,
          readyForCollectionAt: order.ready_for_collection_at,
          lang,
        }) ??
        deliveryBadge({
          deliveryMethod: order.delivery_method,
          status: order.status,
          packedAt: order.packed_at,
          lang,
        })
      }
    />
  );
}

function TimeSuggestedBadge({
  order,
  lang,
}: {
  order: OrderListRow;
  lang: PackLang;
}) {
  const badge = collectTimeSuggestedBadge({
    deliveryMethod: order.delivery_method,
    status: order.status,
    readyForCollectionAt: order.ready_for_collection_at,
    proposedText: order.collect_proposed_text,
    confirmedAt: order.collect_confirmed_at,
    lang,
  });
  if (!badge) return null;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide whitespace-nowrap ${badge.className}`}
      data-tf-time-suggested
    >
      {badge.label}
    </span>
  );
}

function OrderTypeTag({ order, lang }: { order: OrderListRow; lang: PackLang }) {
  const label = orderTypeLabel(order.delivery_method, lang);
  if (!label) return null;
  return (
    <span
      className="text-xs text-[var(--tf-text-muted)] whitespace-nowrap"
      data-tf-order-type={order.delivery_method}
    >
      {label}
    </span>
  );
}

export function OrdersTable({
  orders,
  toPack = [],
  readyToBuy = [],
  hasPrintableLabels = false,
  autoLabelsEnabled = true,
  cutoffHour = 15,
  lang = "en",
  initialStatus = "ALL",
  initialPage = 1,
  initialQuery = "",
}: {
  orders: OrderListRow[];
  toPack?: ToPackListRow[];
  readyToBuy?: ToPackListRow[];
  hasPrintableLabels?: boolean;
  autoLabelsEnabled?: boolean;
  cutoffHour?: number;
  lang?: PackLang;
  initialStatus?: string;
  initialPage?: number;
  initialQuery?: string;
}) {
  const copy = packCopy(lang);
  const labels = labelCopy(lang);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const statusFilter = parseOrdersStatus(
    searchParams.get("status") ?? initialStatus,
  );
  const page = parseOrdersPage(searchParams.get("page") ?? String(initialPage));
  const [query, setQuery] = useState(initialQuery);
  const showingToPack = statusFilter === TO_PACK_FILTER;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== "ALL" && order.status !== statusFilter) return false;
      if (!q) return true;
      const haystack = [
        order.order_ref,
        order.customer_phone ?? "",
        order.customer_name ?? "",
        statusLabel(order.status),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [orders, statusFilter, query]);

  const filteredToPack = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return toPack;
    return toPack.filter((order) =>
      `${order.orderRef} ${order.itemsSummary}`.toLowerCase().includes(q),
    );
  }, [toPack, query]);

  const filteredReady = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return readyToBuy;
    return readyToBuy.filter((order) =>
      `${order.orderRef} ${order.itemsSummary}`.toLowerCase().includes(q),
    );
  }, [readyToBuy, query]);

  const toPackCount = toPack.length + readyToBuy.length;
  const total = showingToPack
    ? filteredToPack.length + filteredReady.length
    : filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / ORDERS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * ORDERS_PAGE_SIZE;
  const pageRows = filtered.slice(startIndex, startIndex + ORDERS_PAGE_SIZE);
  const toPackRows = filteredToPack;
  const showingFrom = total === 0 ? 0 : startIndex + 1;
  const showingTo = Math.min(startIndex + ORDERS_PAGE_SIZE, total);

  function navigate(next: { status?: string; page?: number; q?: string }) {
    router.push(
      buildOrdersHref({
        pathname,
        status: next.status ?? statusFilter,
        page: next.page ?? safePage,
        q: next.q ?? query,
      }),
    );
  }

  if (orders.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-muted/30 px-6 py-16 text-center">
        <ClipboardList className="size-10 text-muted-foreground" />
        <h2 className="mt-4 text-lg font-semibold">No orders yet</h2>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">
          When customers place orders over WhatsApp, they&apos;ll show up here.
          You&apos;re all set — nothing to do until the first one comes in.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className="font-medium">Search</span>
          <Input
            value={query}
            onChange={(event) => {
              const value = event.target.value;
              setQuery(value);
            }}
            onBlur={() => navigate({ page: 1, q: query })}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                navigate({ page: 1, q: query });
              }
            }}
            placeholder="Order ref or phone"
            aria-label="Search orders"
          />
        </label>
        <label className="flex w-full flex-col gap-1 text-sm sm:w-64">
          <span className="font-medium">Status</span>
          <select
            value={statusFilter}
            onChange={(event) =>
              navigate({ status: event.target.value, page: 1 })
            }
            aria-label="Filter by status"
            className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <option value="ALL">All statuses ({orders.length})</option>
            <option value={TO_PACK_FILTER}>
              {copy.toPack} ({toPackCount})
            </option>
            {SELLER_STATUSES.map((status) => {
              const count = orders.filter((order) => order.status === status)
                .length;
              return (
                <option key={status} value={status}>
                  {statusLabel(status)} ({count})
                </option>
              );
            })}
          </select>
        </label>
      </div>

      {showingToPack ? (
        <div className="space-y-6" data-tf-to-pack>
          {filteredToPack.some((order) => order.overdue) ? (
            <p
              className="text-sm text-[var(--tf-text-primary)]"
              data-tf-overdue-pack
            >
              {copy.overdueToPack(
                filteredToPack.filter((order) => order.overdue).length,
              )}
            </p>
          ) : null}
          {filteredReady.length === 0 && filteredToPack.length === 0 ? (
            <p className="rounded-xl border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">
              {copy.emptyToPack}
            </p>
          ) : null}
          {filteredReady.length ? (
            <div className="space-y-3" data-tf-ready-to-buy>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
                {labels.readyToBuy(filteredReady.length)}
              </h2>
              {autoLabelsEnabled ? (
                <p className="text-sm text-[var(--tf-text-secondary)]" data-tf-auto-labels>
                  {labels.autoBuyLine(
                    `${String(cutoffHour).padStart(2, "0")}:00`,
                  )}
                </p>
              ) : null}
              <BuyAllLabels
                orderIds={filteredReady.map((order) => order.id)}
                lang={lang}
              />
              <div className="space-y-2">
                {filteredReady.map((order) => {
                  const failure = order.labelAutoFailure
                    ? sellerLabelFailure({
                        reason: order.labelAutoFailure,
                        bought: order.labelAutoFailure === "partial" ? 1 : 0,
                        total: order.labelAutoFailure === "partial" ? 2 : 0,
                        lang,
                      })
                    : null;
                  return (
                    <div key={order.id} className="space-y-1">
                      <Link
                        href={`/dashboard/orders/${order.id}`}
                        className="flex w-full flex-col gap-2 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 text-left shadow-xs transition-colors hover:bg-[var(--tf-bg-page)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">{order.orderRef}</span>
                          {order.overdue ? (
                            <span
                              className="inline-flex items-center rounded-full border border-tradeflow-status-attention-border bg-tradeflow-status-attention px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-tradeflow-status-attention-text whitespace-nowrap"
                              data-tf-overdue
                            >
                              {copy.overdue}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-sm text-[var(--tf-text-secondary)]">
                          {order.itemsSummary}
                        </p>
                        <p className="text-sm text-[var(--tf-text-primary)]">
                          {copy.dispatchBy}:{" "}
                          {order.dispatchBy
                            ? formatDispatchByDate(order.dispatchBy, lang)
                            : "—"}
                        </p>
                        {failure ? (
                          <p className="text-sm text-[var(--tf-text-primary)]" data-tf-auto-label-failure>
                            {failure.message}
                          </p>
                        ) : null}
                      </Link>
                      {failure?.manualDispatch ? (
                        <Link
                          href={`/dashboard/orders/${order.id}#packing`}
                          className="inline-block px-1 text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
                        >
                          {labels.chooseCourier}
                        </Link>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
          {filteredToPack.length ? (
            <div className="space-y-3" data-tf-not-packed>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
                {labels.notPackedYet(filteredToPack.length)}
              </h2>
              <MarkAllPacked
                orderIds={filteredToPack.map((order) => order.id)}
                lang={lang}
              />
              <div className="space-y-2">
                {toPackRows.map((order) => (
                  <Link
                    key={order.id}
                    href={`/dashboard/orders/${order.id}`}
                    className="flex w-full flex-col gap-2 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 text-left shadow-xs transition-colors hover:bg-[var(--tf-bg-page)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{order.orderRef}</span>
                      {order.overdue ? (
                        <span
                          className="inline-flex items-center rounded-full border border-tradeflow-status-attention-border bg-tradeflow-status-attention px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-tradeflow-status-attention-text whitespace-nowrap"
                          data-tf-overdue
                        >
                          {copy.overdue}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-[var(--tf-text-secondary)]">
                      {order.itemsSummary}
                    </p>
                    <p className="text-sm text-[var(--tf-text-primary)]">
                      {copy.dispatchBy}:{" "}
                      {order.dispatchBy
                        ? formatDispatchByDate(order.dispatchBy, lang)
                        : "—"}
                    </p>
                  </Link>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : filtered.length === 0 ? (
        <p className="rounded-xl border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">
          No orders match this filter.
        </p>
      ) : (
        <>
          {statusFilter === "DISPATCHED" && hasPrintableLabels ? (
            <PrintAllLabels lang={lang} allToday />
          ) : null}
          <p className="text-sm text-muted-foreground" data-tf-orders-showing>
            Showing {showingFrom}–{showingTo} of {total}
          </p>

          <div className="space-y-2 md:hidden">
            {pageRows.map((order) => (
              <Link
                key={order.id}
                href={`/dashboard/orders/${order.id}`}
                className="flex w-full flex-col gap-2 rounded-xl border bg-card p-4 text-left shadow-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold">{order.order_ref}</span>
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <OrderStatusBadge order={order} lang={lang} />
                    <TimeSuggestedBadge order={order} lang={lang} />
                    {order.packed_at ? <PackedBadge lang={lang} /> : null}
                    <OrderTypeTag order={order} lang={lang} />
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm text-muted-foreground">
                  <span>{order.customer_phone ?? "—"}</span>
                  <span className="font-medium text-foreground">
                    {formatPence(order.total_pence)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(order.created_at)}
                </p>
              </Link>
            ))}
          </div>

          <div className="hidden overflow-x-auto rounded-xl border md:block">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/40 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Order</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Created</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((order) => (
                  <tr
                    key={order.id}
                    className="relative border-b last:border-b-0 hover:bg-muted/40"
                  >
                    <td className="px-4 py-3 font-medium">
                      <Link
                        href={`/dashboard/orders/${order.id}`}
                        className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--copalla-mint)]"
                      >
                        {order.order_ref}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1.5">
                        <OrderStatusBadge order={order} lang={lang} />
                        <TimeSuggestedBadge order={order} lang={lang} />
                        {order.packed_at ? <PackedBadge lang={lang} /> : null}
                        <OrderTypeTag order={order} lang={lang} />
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {order.customer_phone ?? "—"}
                    </td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">
                      {formatPence(order.total_pence)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                      {formatDateTime(order.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

          {totalPages > 1 ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              {safePage > 1 ? (
                <Link
                  href={buildOrdersHref({
                    pathname,
                    status: statusFilter,
                    page: safePage - 1,
                    q: query,
                  })}
                  className="inline-flex h-9 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium text-[var(--copalla-navy)] hover:bg-[color-mix(in_srgb,var(--copalla-navy)_6%,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                >
                  Previous
                </Link>
              ) : (
                <span className="inline-flex h-9 items-center px-4 text-sm text-muted-foreground">
                  Previous
                </span>
              )}
              <span className="text-sm text-muted-foreground tabular-nums">
                Page {safePage} of {totalPages}
              </span>
              {safePage < totalPages ? (
                <Link
                  href={buildOrdersHref({
                    pathname,
                    status: statusFilter,
                    page: safePage + 1,
                    q: query,
                  })}
                  className="inline-flex h-9 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium text-[var(--copalla-navy)] hover:bg-[color-mix(in_srgb,var(--copalla-navy)_6%,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                >
                  Next
                </Link>
              ) : (
                <span className="inline-flex h-9 items-center px-4 text-sm text-muted-foreground">
                  Next
                </span>
              )}
            </div>
          ) : null}
    </div>
  );
}
