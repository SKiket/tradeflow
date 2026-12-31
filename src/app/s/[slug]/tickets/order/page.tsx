import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { loadPublicTicketOrder } from "@/lib/events/buyer-pages";
import { loadPublicTicketShop } from "@/lib/events/public-events";
import {
  hasTicketOrderAccess,
  ticketOrderRefParam,
} from "@/lib/events/tokens";
import { limitBookingManage } from "@/lib/rate-limit";

import { OrderClient } from "./order-client";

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

export default async function TicketOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ref?: string; t?: string }>;
}) {
  await connection();
  const { slug } = await params;
  const query = await searchParams;
  const shop = await loadPublicTicketShop(slug);
  if (!shop) notFound();
  const orderRef = ticketOrderRefParam(query.ref);
  const token = typeof query.t === "string" ? query.t : "";
  const headerList = await headers();
  const limited = await limitBookingManage({ headers: headerList }, orderRef, "page");
  if (limited) {
    return (
      <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
        <p className="text-sm">{await limited.text()}</p>
      </div>
    );
  }
  const allowed = await hasTicketOrderAccess({ slug, orderRef, token });
  if (!allowed) notFound();
  const order = await loadPublicTicketOrder({ slug, orderRef });
  if (!order) notFound();
  const copy = ticketBuyerCopy(order.lang);

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
      >
        ← {copy.backToShop}
      </Link>
      <h1 className="tf-page-heading mt-4">{copy.yourTickets}</h1>
      <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
        {copy.orderRef} {order.ref} · {order.eventTitle}
      </p>
      <div className="mt-6">
        <OrderClient slug={shop.slug} orderRef={order.ref} token={token} order={order} />
      </div>
      <LegalFooter lang={order.lang} className="mt-10 px-0" />
    </div>
  );
}
