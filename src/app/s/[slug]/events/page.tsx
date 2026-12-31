import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { formatEventDateTime } from "@/lib/events/format";
import {
  listPublicEvents,
  loadPublicTicketShop,
  shopHasPublicEvents,
} from "@/lib/events/public-events";
import { resolveLang } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) return { title: "Events" };
  return { title: `Events · ${shop.name}` };
}

export default async function StorefrontEventsPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  await connection();
  const { slug } = await params;
  const shop = await loadPublicTicketShop(slug);
  if (!shop || !shop.enabled) notFound();
  if (!(await shopHasPublicEvents(shop.businessId))) notFound();
  const headerList = await headers();
  const lang = resolveLang((headerList.get("accept-language") ?? "").split(",")[0]);
  const copy = ticketBuyerCopy(lang);
  const events = await listPublicEvents(shop.businessId);

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
      >
        ← {copy.backToShop}
      </Link>
      <h1 className="tf-page-heading mt-4">{copy.events}</h1>
      <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">{shop.name}</p>
      <ul className="mt-6 space-y-3">
        {events.map((event) => (
          <li key={event.id}>
            <Link
              href={`/s/${shop.slug}/events/${event.id}`}
              className="block rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-4"
            >
              <p className="font-medium">{event.title}</p>
              <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
                {formatEventDateTime(event.startsAt, lang)}
                {event.venue ? ` · ${event.venue}` : ""}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      <LegalFooter lang={lang} className="mt-10 px-0" />
    </div>
  );
}
