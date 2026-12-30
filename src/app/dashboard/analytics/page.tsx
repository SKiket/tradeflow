import type { ReactNode } from "react";
import Link from "next/link";

import { RangeToggle } from "@/components/dashboard/range-toggle";
import {
  analyticsCopy,
  formatMarginLabel,
  formatProfitChangeLabel,
} from "@/lib/analytics/analytics-copy";
import { fetchPaidOrderFacts, fetchPaidOrderItems } from "@/lib/analytics/paid-orders";
import {
  productProfitKey,
  summarizeLiveProfit,
} from "@/lib/analytics/profit";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import {
  currentWindow,
  inWindow,
  parseAnalyticsRange,
  previousWindow,
} from "@/lib/analytics/ranges";
import { summarizeLiveAnalytics, topProductsByRevenue } from "@/lib/analytics/summarize";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  EMPTY_CUSTOMER_LIFETIME,
  lifetimeByCustomerId,
} from "@/lib/customers/lifetime";
import {
  customerMatchesSegment,
  LAPSED_AFTER_DAYS,
} from "@/lib/customers/segments";
import { formatPence } from "@/lib/orders/display";

import { requireSeller } from "../require-seller";

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  const { range: rangeParam } = await searchParams;
  const range = parseAnalyticsRange(rangeParam);
  const { supabase, businessId } = await requireSeller();

  const [{ facts, error }, customerResult, sellerLang] = await Promise.all([
    fetchPaidOrderFacts(supabase, businessId),
    fetchAllRows<{ id: string; created_at: string }>((from, to) =>
      supabase
        .from("customers")
        .select("id, created_at")
        .eq("business_id", businessId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    getBusinessSellerLanguage(supabase, businessId),
  ]);
  const copy = analyticsCopy(sellerLang);

  if (error || customerResult.error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">{copy.title}</h1>
        <p className="text-sm text-destructive">
          {copy.loadError} {error ?? customerResult.error}
        </p>
      </div>
    );
  }
  const customerRows = customerResult.rows;

  const summary = summarizeLiveAnalytics(facts, range);
  const currentIds = summary.currentFacts.map((row) => row.orderId);
  const priorWindow = previousWindow(range, currentWindow(range));
  const previousIds = facts
    .filter((row) => inWindow(row.paidAt, priorWindow))
    .map((row) => row.orderId);
  const itemOrderIds = [...new Set([...currentIds, ...previousIds])];
  const { items, error: itemsError } = await fetchPaidOrderItems(
    supabase,
    businessId,
    itemOrderIds,
  );
  const topProducts = topProductsByRevenue(summary.currentFacts, items);
  const liveProfit = summarizeLiveProfit(facts, itemsError ? [] : items, range);
  const profitByProduct = new Map(
    liveProfit.current.products.map((row) => [
      productProfitKey(row.productId, row.name),
      row,
    ]),
  );
  const coverage = liveProfit.current.coveragePercent;
  const missingCosts = !itemsError && coverage < 100;
  const noCostedSales = itemsError || liveProfit.current.profitPence == null;
  const showMissingHint = !itemsError && coverage === 0;

  const orderResult = await fetchAllRows<{
    customer_id: string | null;
    status: string;
    total_pence: number | null;
    refunded_amount_pence: number | null;
    created_at: string;
  }>((from, to) =>
    supabase
      .from("orders")
      .select(
        "customer_id, status, total_pence, refunded_amount_pence, created_at",
      )
      .eq("business_id", businessId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (orderResult.error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">{copy.title}</h1>
        <p className="text-sm text-destructive">
          {copy.loadError} {orderResult.error}
        </p>
      </div>
    );
  }
  const lifetime = lifetimeByCustomerId(
    orderResult.rows.map((row) => ({
      customer_id: row.customer_id ?? null,
      status: row.status,
      total_pence: row.total_pence ?? 0,
      refunded_amount_pence: row.refunded_amount_pence ?? 0,
      created_at: row.created_at,
    })),
  );
  const lapsedCount = customerRows.filter((row) => {
    const stats = lifetime.get(row.id) ?? EMPTY_CUSTOMER_LIFETIME;
    return customerMatchesSegment(stats, "lapsed");
  }).length;

  const up = (summary.revenueChange ?? 0) > 0;
  const down = (summary.revenueChange ?? 0) < 0;
  const profitUp = (liveProfit.profitChange ?? 0) > 0;
  const profitDown = (liveProfit.profitChange ?? 0) < 0;
  const periodLabel = copy.thisPeriod(range);
  const priorLabel = copy.priorPeriod(range);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="tf-page-heading">{copy.title}</h1>
          <p className="text-sm text-muted-foreground">{copy.subtitle}</p>
        </div>
        <RangeToggle
          range={range}
          basePath="/dashboard/analytics"
          labels={copy.range}
          ariaLabel={copy.periodAria}
        />
      </div>

      {lapsedCount > 0 ? (
        <p className="rounded-xl border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-4 py-3 text-sm text-tradeflow-status-warning-text">
          <Link
            href="/dashboard/customers?segment=lapsed"
            className="font-medium underline-offset-4 hover:underline"
          >
            {copy.lapsed(lapsedCount, LAPSED_AFTER_DAYS)}
          </Link>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {copy.lapsedNone(LAPSED_AFTER_DAYS)}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          label={copy.revenue(periodLabel)}
          value={formatPence(summary.current.revenuePence)}
          hint={
            <span
              className={
                up
                  ? "text-[var(--copalla-teal-deep)]"
                  : down
                    ? "text-tradeflow-status-danger-text"
                    : "text-[var(--tf-text-muted)]"
              }
            >
              {summary.revenueChange == null
                ? copy.noPrior
                : summary.revenueChange === 0
                  ? `0% ${copy.vsPrior}`
                  : `${summary.revenueChange > 0 ? "+" : ""}${summary.revenueChange}% ${copy.vsPrior}`}{" "}
              ({priorLabel})
            </span>
          }
        />
        <StatCard
          label={copy.grossProfit}
          value={
            noCostedSales
              ? copy.dash
              : formatPence(liveProfit.current.profitPence ?? 0)
          }
          hint={
            showMissingHint ? (
              <MissingCostHint copyHint={copy.missingProfitHint} stock={copy.stockLink} />
            ) : noCostedSales ? (
              copy.dash
            ) : (
              <span
                className={
                  profitUp
                    ? "text-[var(--copalla-teal-deep)]"
                    : profitDown
                      ? "text-tradeflow-status-danger-text"
                      : "text-[var(--tf-text-muted)]"
                }
              >
                {formatProfitChangeLabel(liveProfit.profitChange, copy)} (
                {priorLabel})
              </span>
            )
          }
        />
        <StatCard
          label={copy.margin}
          value={formatMarginLabel(liveProfit.current.marginPercent, copy.dash)}
          hint={
            showMissingHint ? (
              <MissingCostHint copyHint={copy.missingProfitHint} stock={copy.stockLink} />
            ) : (
              copy.grossProfit
            )
          }
        />
        <StatCard
          label={copy.orders}
          value={String(summary.current.orderCount)}
          hint={copy.priorOrders(priorLabel, summary.previous.orderCount)}
        />
        <StatCard
          label={copy.aov}
          value={formatPence(summary.aovPence)}
          hint={copy.aovHint}
        />
        <StatCard
          label={copy.repeatRevenue}
          value={`${summary.split.repeatSharePercent}%`}
          hint={copy.repeatHint(formatPence(summary.split.repeatRevenuePence))}
        />
      </div>

      {missingCosts ? (
        <p className="text-sm text-muted-foreground">
          {copy.coverage(coverage, liveProfit.current.uncostedQuantity)}{" "}
          <Link
            href="/dashboard/stock"
            className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
          >
            {copy.stockLink}
          </Link>
        </p>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {copy.revenueBy(range)}
        </h2>
        {summary.buckets.length === 0 ? (
          <p className="rounded-xl border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">
            {copy.noPaidOrders}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-sm">
              <thead className="border-b bg-muted/40 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">{copy.periodCol}</th>
                  <th className="px-4 py-3 text-right">{copy.ordersCol}</th>
                  <th className="px-4 py-3 text-right">{copy.revenueCol}</th>
                </tr>
              </thead>
              <tbody>
                {summary.buckets.map((row) => (
                  <tr key={row.key} className="border-b last:border-b-0">
                    <td className="px-4 py-3">
                      <span className="font-medium">{row.label}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {row.key}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-sans tabular-nums">
                      {row.orderCount}
                    </td>
                    <td className="px-4 py-3 text-right font-sans tabular-nums">
                      {formatPence(row.revenuePence)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          {copy.topProducts}
        </h2>
        {itemsError ? (
          <p className="text-sm text-destructive">
            {copy.productsError} {itemsError}
          </p>
        ) : topProducts.length === 0 ? (
          <p className="rounded-xl border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">
            {copy.noProductSales}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[28rem] text-sm">
              <thead className="border-b bg-muted/40 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">{copy.topProducts}</th>
                  <th className="px-4 py-3 text-right">{copy.revenueCol}</th>
                  <th className="px-4 py-3 text-right">{copy.profitCol}</th>
                  <th className="px-4 py-3 text-right">{copy.marginCol}</th>
                </tr>
              </thead>
              <tbody>
                {topProducts.map((product, index) => {
                  const profit = profitByProduct.get(
                    productProfitKey(product.productId, product.name),
                  );
                  return (
                    <tr
                      key={product.productId ?? product.name}
                      className="border-b last:border-b-0"
                    >
                      <td className="px-4 py-3">
                        <span className="mr-2 text-xs tabular-nums text-muted-foreground">
                          {index + 1}.
                        </span>
                        <span className="font-medium">{product.name}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {copy.sold(product.quantity)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-sans font-medium tabular-nums">
                        {formatPence(product.revenuePence)}
                      </td>
                      <td className="px-4 py-3 text-right font-sans tabular-nums">
                        {profit?.profitPence == null
                          ? copy.dash
                          : formatPence(profit.profitPence)}
                      </td>
                      <td className="px-4 py-3 text-right font-sans tabular-nums">
                        {formatMarginLabel(
                          profit?.marginPercent ?? null,
                          copy.dash,
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function MissingCostHint({
  copyHint,
  stock,
}: {
  copyHint: string;
  stock: string;
}) {
  return (
    <span>
      {copyHint}{" "}
      <Link
        href="/dashboard/stock"
        className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
      >
        {stock}
      </Link>
    </span>
  );
}

function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: ReactNode;
}) {
  return (
    <div className="rounded-xl border px-4 py-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 font-sans text-2xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
