import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import { loadPublicBookingShop } from "@/lib/bookings/public-shop";
import { resolveLang } from "@/lib/i18n";

import { BookForm } from "./book-form";

export const dynamic = "force-dynamic";

interface BookPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ cancelled?: string }>;
}

async function pageLang() {
  const headerList = await headers();
  const accept = headerList.get("accept-language") ?? "";
  return resolveLang(accept.split(",")[0]?.trim() ?? "");
}

export async function generateMetadata({
  params,
}: BookPageProps): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicBookingShop(slug);
  if (!shop) return { title: "Book" };
  return { title: `Book · ${shop.name}` };
}

export default async function StorefrontBookPage({
  params,
  searchParams,
}: BookPageProps) {
  await connection();
  const { slug } = await params;
  const query = await searchParams;
  const shop = await loadPublicBookingShop(slug);
  if (!shop || !shop.offered) notFound();
  const lang = await pageLang();
  const copy = buyerBookingCopy(lang);

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        ← {copy.backToShop}
      </Link>
      <h1 className="tf-page-heading mt-4">{copy.title}</h1>
      <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">{shop.name}</p>
      {query.cancelled === "1" ? (
        <p className="mt-4 rounded-[12px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-2 text-sm">
          {copy.cancelledReturn}
        </p>
      ) : null}
      {!shop.available ? (
        <div className="mt-6 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-12 text-center">
          <p className="text-base font-semibold">{copy.bookingUnavailable}</p>
        </div>
      ) : (
        <div className="mt-6">
          <BookForm
            slug={shop.slug}
            lang={lang}
            timezone={shop.timezone}
            services={shop.services}
            freeCancelHours={shop.freeCancelHours}
            policyNote={shop.policyNote}
          />
        </div>
      )}
      <LegalFooter lang={lang} className="mt-10 px-0" />
    </div>
  );
}
