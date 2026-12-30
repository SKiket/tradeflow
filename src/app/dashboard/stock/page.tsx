import Link from "next/link";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { stockReportCopy } from "@/lib/inventory/stock-report-copy";
import { loadStockReport } from "@/lib/inventory/stock-report-load";
import {
  itemLabel,
  reorderCopyLine,
  STOCK_TABLE_PAGE_SIZE,
} from "@/lib/inventory/stock-report";
import { formatPence } from "@/lib/orders/display";
import {
  clampListPage,
  pageWindow,
  parseListPage,
  slicePage,
} from "@/lib/pagination";

import { requireSeller } from "../require-seller";
import { CopyReorderButton } from "./copy-reorder-button";

export default async function StockPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const { supabase, businessId } = await requireSeller();
  const params = searchParams ? await searchParams : {};
  const sellerLang = await getBusinessSellerLanguage(supabase, businessId);
  const copy = stockReportCopy(sellerLang);
  const { report, error } = await loadStockReport(supabase, businessId);

  if (error || !report) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">{copy.title}</h1>
        <p className="text-sm text-destructive">
          {copy.loadError} {error}
        </p>
      </div>
    );
  }

  const page = clampListPage(
    parseListPage(params.page),
    report.table.length,
    STOCK_TABLE_PAGE_SIZE,
  );
  const totalPages = Math.max(
    1,
    Math.ceil(report.table.length / STOCK_TABLE_PAGE_SIZE),
  );
  const tableRows = slicePage(report.table, page, STOCK_TABLE_PAGE_SIZE);
  const window = pageWindow(page, STOCK_TABLE_PAGE_SIZE, report.table.length);
  const missingPreview = report.missingCost.slice(0, 8);
  const copyText = report.reorder.map(reorderCopyLine).join("\n");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="tf-page-heading">{copy.title}</h1>
        <p className="text-sm text-muted-foreground">{copy.intro}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border px-4 py-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {copy.stockValue}
          </p>
          <p className="mt-1 font-sans text-3xl font-semibold tabular-nums">
            {formatPence(report.stockValuePence)}
          </p>
        </div>
        <div className="rounded-xl border px-4 py-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {copy.costed(report.costedCount)}
          </p>
          <p className="mt-1 font-sans text-3xl font-semibold tabular-nums">
            {report.costedCount}
          </p>
          {report.missingCostCount > 0 ? (
            <div className="mt-2 rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text">
              <p className="font-medium">{copy.missing(report.missingCostCount)}</p>
              <ul className="mt-1 space-y-1">
                {missingPreview.map((item) => (
                  <li key={item.variantId}>
                    <Link
                      href={`/dashboard/products/${item.productId}`}
                      className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
                    >
                      {itemLabel(item.productName, item.variantLabel)}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div className="rounded-xl border px-4 py-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {copy.reorderCount}
          </p>
          <p className="mt-1 font-sans text-3xl font-semibold tabular-nums">
            {report.reorderCount}
          </p>
        </div>
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-[family-name:var(--font-heading)] text-lg font-semibold">
            {copy.needsReordering}
          </h2>
          {report.reorderCount > 0 ? (
            <CopyReorderButton
              text={copyText}
              copyLabel={copy.copyList}
              copiedLabel={copy.copied}
            />
          ) : null}
        </div>
        {report.reorderCount === 0 ? (
          <p className="rounded-xl border px-4 py-6 text-sm text-muted-foreground">
            {copy.emptyReorder}
          </p>
        ) : (
          <ul className="space-y-3">
            {report.reorder.map((item) => (
              <li
                key={item.variantId}
                className="rounded-xl border px-4 py-3 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {itemLabel(item.productName, item.variantLabel)}
                    </p>
                    <p className="mt-1 tabular-nums text-muted-foreground">
                      {copy.available}: {item.available} · {copy.threshold}:{" "}
                      {item.threshold} · {copy.sold30d}: {item.sold30d}
                    </p>
                    {item.daysLeft != null ? (
                      <p className="mt-1 tabular-nums">{copy.daysLeft(item.daysLeft)}</p>
                    ) : null}
                    {item.suggestedQty != null ? (
                      <p className="mt-1">
                        <span className="font-medium tabular-nums">
                          {copy.suggested}: {item.suggestedQty}
                        </span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {copy.suggestedHint}
                        </span>
                      </p>
                    ) : null}
                    {item.lastSupplier || item.lastUnitCostPence != null ? (
                      <p className="mt-1 text-muted-foreground">
                        {item.lastSupplier
                          ? `${copy.lastSupplier}: ${item.lastSupplier}`
                          : null}
                        {item.lastSupplier && item.lastUnitCostPence != null
                          ? " · "
                          : null}
                        {item.lastUnitCostPence != null
                          ? `${copy.lastCost}: ${formatPence(item.lastUnitCostPence)}`
                          : null}
                      </p>
                    ) : null}
                  </div>
                  <Link
                    href={`/dashboard/products/${item.productId}`}
                    className="inline-flex min-h-11 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium text-[var(--copalla-navy)] hover:bg-[color-mix(in_srgb,var(--copalla-navy)_6%,white)]"
                  >
                    {copy.receiveStock}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-[family-name:var(--font-heading)] text-lg font-semibold">
          {copy.allStock}
        </h2>
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[36rem] text-sm">
            <caption className="sr-only">{copy.allStock}</caption>
            <thead className="border-b bg-muted/40 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3">
                  {copy.product}
                </th>
                <th scope="col" className="px-4 py-3">
                  {copy.variant}
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  {copy.onHand}
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  {copy.averageCost}
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  {copy.value}
                </th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => (
                <tr key={row.variantId} className="border-b last:border-b-0">
                  <th scope="row" className="px-4 py-3 text-left font-medium">
                    <Link
                      href={`/dashboard/products/${row.productId}`}
                      className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
                    >
                      {row.productName}
                    </Link>
                  </th>
                  <td className="px-4 py-3">{row.variantLabel?.trim() || "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{row.onHand}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {row.avgCostPence == null
                      ? copy.costNotSet
                      : formatPence(row.avgCostPence)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {row.valuePence == null ? "—" : formatPence(row.valuePence)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.table.length > STOCK_TABLE_PAGE_SIZE ? (
          <div className="flex items-center justify-between gap-3 text-sm">
            <PageLink
              page={page - 1}
              disabled={page <= 1}
              label={copy.prev}
            />
            <p className="text-muted-foreground">
              {copy.pageOf(page, totalPages)}
              {` (${window.from}–${window.to})`}
            </p>
            <PageLink
              page={page + 1}
              disabled={page >= totalPages}
              label={copy.next}
            />
          </div>
        ) : null}
      </section>
    </div>
  );
}

function PageLink({
  page,
  disabled,
  label,
}: {
  page: number;
  disabled: boolean;
  label: string;
}) {
  if (disabled) {
    return (
      <span className="inline-flex min-h-11 items-center text-muted-foreground">
        {label}
      </span>
    );
  }
  return (
    <Link
      href={`/dashboard/stock?page=${page}`}
      className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
    >
      {label}
    </Link>
  );
}
