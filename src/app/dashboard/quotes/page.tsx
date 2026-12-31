import Link from "next/link";

import { requireBookingsSeller } from "@/lib/bookings/require-bookings";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { formatGbpPence } from "@/lib/money/gbp";
import { expireSentQuotesForBusiness } from "@/lib/quotes/expire";
import { quoteStatusLabel, quotesCopy } from "@/lib/quotes/copy";
import { createAdminClient } from "@/lib/supabase/admin";

const FILTERS = ["draft", "sent", "booked", "declined", "expired"] as const;

export default async function QuotesListPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const seller = await requireBookingsSeller();
  const params = await searchParams;
  const lang = ((await getBusinessSellerLanguage(seller.supabase, seller.businessId)) ??
    "en") as "en" | "fr";
  const copy = quotesCopy(lang);
  await expireSentQuotesForBusiness(createAdminClient(), seller.businessId);

  const status = FILTERS.includes(params.status as (typeof FILTERS)[number])
    ? (params.status as (typeof FILTERS)[number])
    : "";

  let query = seller.supabase
    .from("quotes")
    .select("id, quote_ref, status, title, buyer_name, total_pence, valid_until")
    .eq("business_id", seller.businessId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (status) query = query.eq("status", status);
  const { data } = await query;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="tf-page-heading">{copy.title}</h1>
        <Link
          href="/dashboard/quotes/new"
          className="inline-flex min-h-11 items-center rounded-full bg-[var(--copalla-amber)] px-4 text-sm font-medium text-[var(--copalla-navy)]"
        >
          {copy.newQuote}
        </Link>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link
          href="/dashboard/quotes"
          className={`min-h-11 rounded-full border px-3 py-2 text-sm ${
            !status ? "border-[var(--copalla-navy)] bg-[var(--tf-highlight-bg)]" : ""
          }`}
        >
          {copy.title}
        </Link>
        {FILTERS.map((value) => (
          <Link
            key={value}
            href={`/dashboard/quotes?status=${value}`}
            className={`min-h-11 rounded-full border px-3 py-2 text-sm ${
              status === value ? "border-[var(--copalla-navy)] bg-[var(--tf-highlight-bg)]" : ""
            }`}
          >
            {quoteStatusLabel(value, lang)}
          </Link>
        ))}
      </div>
      {(data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.empty}</p>
      ) : (
        <ul className="space-y-3">
          {(data ?? []).map((row) => (
            <li key={row.id as string}>
              <Link
                href={`/dashboard/quotes/${row.id}`}
                className="block rounded-xl border p-4"
              >
                <p className="font-medium">{row.title as string}</p>
                <p className="text-sm text-muted-foreground">
                  {copy.customer}: {(row.buyer_name as string) || "—"}
                </p>
                <p className="font-sans text-sm tabular-nums">
                  {copy.total}: {formatGbpPence(Number(row.total_pence), lang)}
                </p>
                <p className="text-sm">
                  {copy.validUntil}:{" "}
                  {row.valid_until ? String(row.valid_until).slice(0, 10) : "—"}
                </p>
                <p className="text-sm">
                  {copy.status}: {quoteStatusLabel(String(row.status), lang)}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
