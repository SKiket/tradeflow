import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { loadPublicTicket } from "@/lib/events/buyer-pages";
import { formatEventDateTime, ticketRefParam } from "@/lib/events/format";
import { loadPublicTicketShop } from "@/lib/events/public-events";
import { ticketQrSvg } from "@/lib/events/qr";
import { hasTicketAccess } from "@/lib/events/tokens";
import { limitBookingManage } from "@/lib/rate-limit";

import { TicketClient } from "./ticket-client";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) return { title: "Ticket" };
  return { title: `Ticket · ${shop.name}` };
}

export default async function TicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; ticketRef: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  await connection();
  const { slug, ticketRef: rawRef } = await params;
  const query = await searchParams;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) notFound();
  const ticketRef = ticketRefParam(rawRef);
  const token = typeof query.t === "string" ? query.t : "";
  const headerList = await headers();
  const limited = await limitBookingManage({ headers: headerList }, ticketRef, "page");
  if (limited) {
    return (
      <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
        <p className="text-sm">{await limited.text()}</p>
      </div>
    );
  }

  const ticket = ticketRef ? await loadPublicTicket({ slug, ticketRef }) : null;
  const copy = ticketBuyerCopy(ticket?.lang ?? "en");
  if (!ticket) {
    await hasTicketAccess({ slug, ticketRef, version: 1, token });
    notFound();
  }

  const allowed = await hasTicketAccess({
    slug,
    ticketRef,
    version: ticket.version,
    token,
  });
  if (!allowed) {
    const moved = ticket.version > 1 || ticket.transferCount > 0;
    return (
      <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
        <p className="text-base font-medium">{moved ? copy.moved : copy.invalidLink}</p>
        <LegalFooter lang={ticket.lang} className="mt-10 px-0" />
      </div>
    );
  }

  const qr = await ticketQrSvg(ticket.ref, ticket.version);
  const banner = ticket.eventCancelled
    ? copy.eventCancelled
    : ticket.status === "checked_in"
      ? copy.checkedIn
      : ticket.status === "refunded"
        ? copy.refunded
        : ticket.status === "cancelled"
          ? copy.cancelled
          : copy.valid;

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
      >
        ← {copy.backToShop}
      </Link>
      <div className="mt-6 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6 text-center">
        <p className="text-sm font-medium">{banner}</p>
        <h1 className="tf-page-heading mt-3">{ticket.eventTitle}</h1>
        <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
          {formatEventDateTime(ticket.startsAt, ticket.lang)}
          {ticket.venue ? ` · ${ticket.venue}` : ""}
        </p>
        <p className="mt-4 text-lg font-medium">{ticket.holderName}</p>
        <p className="text-sm text-[var(--tf-text-secondary)]">{ticket.typeName}</p>
        <p className="mt-4 font-sans text-3xl font-semibold tracking-wide tabular-nums">
          {ticket.ref}
        </p>
        <div
          id="ticket-qr"
          className="mx-auto mt-4 w-48"
          dangerouslySetInnerHTML={{ __html: qr }}
        />
      </div>
      {ticket.canTransfer ? (
        <div className="mt-6">
          <TicketClient
            slug={shop.slug}
            ticketRef={ticket.ref}
            token={token}
            lang={ticket.lang}
          />
        </div>
      ) : null}
      <LegalFooter lang={ticket.lang} className="mt-10 px-0" />
    </div>
  );
}
