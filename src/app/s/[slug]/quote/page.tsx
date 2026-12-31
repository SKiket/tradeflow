import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import { cancellationPolicyLine } from "@/lib/bookings/policy-copy";
import { formatGbpPence } from "@/lib/money/gbp";
import { loadPublicQuoteView } from "@/lib/quotes/access";
import { quoteBuyerCopy } from "@/lib/quotes/buyer-copy";
import { quoteRefParam } from "@/lib/quotes/quote-ref";
import { limitQuoteAccess } from "@/lib/rate-limit";

import { BookForm } from "../book/book-form";
import { QuoteActions } from "./quote-actions";

export const dynamic = "force-dynamic";

interface QuotePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ref?: string; t?: string }>;
}

export async function generateMetadata({ params }: QuotePageProps): Promise<Metadata> {
  const { slug } = await params;
  return { title: `Quote · ${slug}` };
}

export default async function StorefrontQuotePage({ params, searchParams }: QuotePageProps) {
  await connection();
  const { slug } = await params;
  const query = await searchParams;
  const quoteRef = quoteRefParam(query.ref);
  const token = typeof query.t === "string" ? query.t : "";
  const headerList = await headers();
  const limited = await limitQuoteAccess({ headers: headerList }, quoteRef, "page");
  if (limited) {
    return (
      <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
        <p className="text-sm">{await limited.text()}</p>
        <LegalFooter lang="en" className="mt-10 px-0" />
      </div>
    );
  }

  const quote = await loadPublicQuoteView({ slug, quoteRef, token });
  if (!quote) notFound();
  const lang = quote.buyerLang;
  const copy = quoteBuyerCopy(lang);
  const bookCopy = buyerBookingCopy(lang);
  const money = (pence: number) => formatGbpPence(pence, lang);

  const closedMessage =
    quote.status === "expired"
      ? copy.expired
      : quote.status === "declined"
        ? copy.declined
        : quote.status === "booked"
          ? copy.booked
          : quote.status === "cancelled"
            ? copy.cancelled
            : quote.replaced
              ? copy.replaced
              : quote.status !== "sent"
                ? copy.expired
                : null;

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${quote.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        ← {bookCopy.backToShop}
      </Link>
      <h1 className="tf-page-heading mt-4">{quote.title}</h1>
      <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">{quote.shopName}</p>

      <ul className="mt-6 space-y-2">
        {quote.lines.map((line, index) => (
          <li
            key={`${line.description}-${index}`}
            className="rounded-[12px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-3"
          >
            <p className="font-medium">{line.description}</p>
            <p className="font-sans text-sm tabular-nums text-[var(--tf-text-secondary)]">
              {copy.qty} {line.quantity} · {money(line.unitPricePence)} · {money(line.lineTotalPence)}
            </p>
          </li>
        ))}
      </ul>

      <div className="mt-4 space-y-1 font-sans tabular-nums">
        <p>
          {copy.total} {money(quote.totalPence)}
        </p>
        <p>
          {copy.dueNow} {money(quote.dueNowPence)}
        </p>
        <p>
          {copy.balance} {money(quote.balancePence)}
        </p>
      </div>
      {quote.validUntil ? (
        <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
          {copy.validUntil} {quote.validUntil.slice(0, 10)}
        </p>
      ) : null}
      {quote.notes ? (
        <p className="mt-3 text-sm">
          {copy.notes}: {quote.notes}
        </p>
      ) : null}
      <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
        {cancellationPolicyLine(quote.freeCancelHours, lang)}
      </p>
      {quote.policyNote ? (
        <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">{quote.policyNote}</p>
      ) : null}

      {closedMessage ? (
        <div className="mt-6 space-y-3">
          <p className="text-base font-semibold">{closedMessage}</p>
          {quote.replacementPath ? (
            <Link
              href={quote.replacementPath}
              className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline"
            >
              {copy.openNew}
            </Link>
          ) : null}
        </div>
      ) : !quote.available ? (
        <p className="mt-6 text-base font-semibold">{copy.unavailable}</p>
      ) : quote.readyToBook ? (
        <div className="mt-6">
          <BookForm
            slug={quote.slug}
            lang={lang}
            timezone={quote.timezone}
            services={[
              {
                id: "quote",
                name: quote.title,
                durationMinutes: quote.durationMinutes,
                pricePence: quote.totalPence,
                payNowPence: quote.dueNowPence,
              },
            ]}
            freeCancelHours={quote.freeCancelHours}
            policyNote={quote.policyNote}
            quoteRef={quoteRef}
            quoteToken={token}
            initialName={quote.buyerName}
            initialPhone={quote.buyerPhone}
          />
        </div>
      ) : (
        <QuoteActions slug={quote.slug} quoteRef={quoteRef} token={token} lang={lang} />
      )}
      <LegalFooter lang={lang} className="mt-10 px-0" />
    </div>
  );
}
