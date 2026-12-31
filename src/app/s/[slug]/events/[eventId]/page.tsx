import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { formatEventDateTime } from "@/lib/events/format";
import { loadPublicEvent, loadPublicTicketShop } from "@/lib/events/public-events";
import { resolveLang } from "@/lib/i18n";

import { BuyForm } from "./buy-form";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; eventId: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) return { title: "Event" };
  return { title: `Event · ${shop.name}` };
}

export default async function StorefrontEventDetailPage({
  params,
}: {
  params: Promise<{ slug: string; eventId: string }>;
}) {
  await connection();
  const { slug, eventId } = await params;
  const shop = await loadPublicTicketShop(slug);
  if (!shop || !shop.enabled) notFound();
  const event = await loadPublicEvent(shop.businessId, eventId);
  if (!event) notFound();
  const headerList = await headers();
  const lang = resolveLang((headerList.get("accept-language") ?? "").split(",")[0]);
  const copy = ticketBuyerCopy(lang);

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}/events`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
      >
        ← {copy.backToEvents}
      </Link>
      <h1 className="tf-page-heading mt-4">{event.title}</h1>
      <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
        {formatEventDateTime(event.startsAt, lang)}
        {event.venue ? ` · ${event.venue}` : ""}
      </p>
      {event.description ? (
        <p className="mt-4 text-sm text-[var(--tf-text-secondary)]">{event.description}</p>
      ) : null}
      <div className="mt-6">
        <BuyForm slug={shop.slug} eventId={event.id} lang={lang} types={event.types} />
      </div>
      <LegalFooter lang={lang} className="mt-10 px-0" />
    </div>
  );
}
