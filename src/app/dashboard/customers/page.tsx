import { Users } from "lucide-react";
import Link from "next/link";

import { ListPager } from "@/components/dashboard/list-pager";
import {
  priorPeriodLabel,
  RangeToggle,
  thisPeriodLabel,
} from "@/components/dashboard/range-toggle";
import { fetchPaidOrderFacts } from "@/lib/analytics/paid-orders";
import { parseAnalyticsRange } from "@/lib/analytics/ranges";
import { summarizeLiveAnalytics } from "@/lib/analytics/summarize";
import {
  customersHref,
  loadCustomersPageData,
} from "@/lib/customers/list-page";
import { LAPSED_AFTER_DAYS } from "@/lib/customers/segments";
import { formatPence } from "@/lib/orders/display";

import { requireSeller } from "../require-seller";

import { CustomersTable } from "./customers-table";
import { TopCustomers } from "./top-customers";

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{
    segment?: string;
    range?: string;
    sort?: string;
    page?: string;
  }>;
}) {
  const {
    segment: segmentParam,
    range: rangeParam,
    sort: sortParam,
    page: pageParam,
  } = await searchParams;
  const range = parseAnalyticsRange(rangeParam);
  const { supabase, businessId } = await requireSeller();

  const [list, { facts, error: factsError }] = await Promise.all([
    loadCustomersPageData(supabase, businessId, {
      segment: segmentParam,
      sort: sortParam,
      page: pageParam,
    }),
    fetchPaidOrderFacts(supabase, businessId),
  ]);

  if (list.error || factsError) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Customers</h1>
        <p className="text-sm text-destructive">
          Couldn&apos;t load customers. {list.error ?? factsError}
        </p>
      </div>
    );
  }

  const summary = summarizeLiveAnalytics(facts, range);
  const sort = list.sort;
  const initialSegment = list.segment;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="tf-page-heading">Customers</h1>
        <p className="text-sm text-muted-foreground">
          {list.totalCustomers === 0
            ? "Buyers will appear here after they message you or place an order."
            : `${list.totalCustomers} customer${list.totalCustomers === 1 ? "" : "s"}.`}
        </p>
      </div>

      {list.totalCustomers === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-muted/30 px-6 py-16 text-center">
          <Users className="size-10 text-muted-foreground" />
          <h2 className="mt-4 text-lg font-semibold">No customers yet</h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            When someone messages your shop or checks out, they&apos;ll show up
            here with their order history.
          </p>
        </div>
      ) : (
        <>
          {list.lapsedCount > 0 ? (
            <Link
              href="/dashboard/customers?segment=lapsed"
              className="block rounded-xl border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-4 py-3 text-sm text-tradeflow-status-warning-text hover:bg-[var(--tf-bg-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
            >
              {`${list.lapsedCount} customer${list.lapsedCount === 1 ? "" : "s"} haven't ordered in ${LAPSED_AFTER_DAYS}+ days`}
            </Link>
          ) : (
            <p className="rounded-xl border px-4 py-3 text-sm text-muted-foreground">
              {`Lapsed: 0 customers beyond ${LAPSED_AFTER_DAYS} days.`}
            </p>
          )}

          <section className="space-y-3 rounded-xl border px-4 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold">
                  New vs repeat revenue · {thisPeriodLabel(range)}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {summary.current.revenuePence === 0
                    ? "No paid orders in this period."
                    : `${summary.split.repeatSharePercent}% of revenue from repeat customers (${formatPence(summary.split.repeatRevenuePence)} of ${formatPence(summary.current.revenuePence)}).`}
                </p>
              </div>
              <RangeToggle
                range={range}
                basePath="/dashboard/customers"
                extraParams={{ sort, segment: initialSegment }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              New {formatPence(summary.split.newRevenuePence)} · Repeat{" "}
              {formatPence(summary.split.repeatRevenuePence)} · vs{" "}
              {priorPeriodLabel(range)}
            </p>
          </section>

          {list.topCustomers.length > 0 ? (
            <TopCustomers customers={list.topCustomers} />
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Link
              href={customersHref({
                sort: "recent",
                range,
                segment: initialSegment,
              })}
              className={
                sort === "recent"
                  ? "rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background"
                  : "rounded-md border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
              }
            >
              Recent activity
            </Link>
            <Link
              href={customersHref({
                sort: "lifetime",
                range,
                segment: initialSegment,
              })}
              className={
                sort === "lifetime"
                  ? "rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background"
                  : "rounded-md border px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
              }
            >
              Highest lifetime value
            </Link>
          </div>

          <CustomersTable
            customers={list.pageRows}
            initialSegment={initialSegment}
            segmentCounts={list.segmentCounts}
            range={range}
            sort={sort}
          />

          {list.listedTotal > 0 ? (
            <ListPager
              page={list.page}
              pageCount={list.pageCount}
              showing={`Showing ${list.from}-${list.to} of ${list.listedTotal}`}
              prevHref={
                list.page > 1
                  ? customersHref({
                      sort,
                      range,
                      segment: initialSegment,
                      page: list.page - 1,
                    })
                  : null
              }
              nextHref={
                list.page < list.pageCount
                  ? customersHref({
                      sort,
                      range,
                      segment: initialSegment,
                      page: list.page + 1,
                    })
                  : null
              }
            />
          ) : null}
        </>
      )}
    </div>
  );
}
