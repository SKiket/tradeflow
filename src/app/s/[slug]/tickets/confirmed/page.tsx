import type { Metadata } from "next";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { loadConfirmedTicketOrder } from "@/lib/events/buyer-pages";
import { loadPublicTicketShop } from "@/lib/events/public-events";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) return { title: "Tickets" };
  return { title: `Tickets · ${shop.name}` };
}

export default async function TicketConfirmedPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ session_id?: string }>;
}) {
  await connection();
  const { slug } = await params;
  const query = await searchParams;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) notFound();
  const confirmed = await loadConfirmedTicketOrder({
    slug,
    sessionId: query.session_id,
  });
  const lang = confirmed?.lang ?? "en";
  const copy = ticketBuyerCopy(lang);

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <h1 className="tf-page-heading">{copy.confirmed}</h1>
      {confirmed ? (
        <Link
          href={confirmed.managePath}
          className="mt-6 inline-flex min-h-11 items-center rounded-full bg-[var(--tenant-accent)] px-5 text-sm font-semibold text-[var(--tenant-accent-text)]"
        >
          {copy.yourTickets}
        </Link>
      ) : (
        <p className="mt-4 text-sm">{copy.loadError}</p>
      )}
      <LegalFooter lang={lang} className="mt-10 px-0" />
    </div>
  );
}
