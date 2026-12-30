import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import { loadConfirmedBooking } from "@/lib/bookings/confirmed";
import { loadPublicBookingShop } from "@/lib/bookings/public-shop";
import { resolveLang } from "@/lib/i18n";

import { ConfirmedCard } from "./confirmed-card";

export const dynamic = "force-dynamic";

interface ConfirmedPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ session_id?: string; booking_ref?: string }>;
}

async function pageLang() {
  const headerList = await headers();
  const accept = headerList.get("accept-language") ?? "";
  return resolveLang(accept.split(",")[0]?.trim() ?? "");
}

export async function generateMetadata({
  params,
}: ConfirmedPageProps): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicBookingShop(slug);
  if (!shop) return { title: "Booked" };
  return { title: `Booked · ${shop.name}` };
}

export default async function BookingConfirmedPage({
  params,
  searchParams,
}: ConfirmedPageProps) {
  await connection();
  const { slug } = await params;
  const query = await searchParams;
  const shop = await loadPublicBookingShop(slug);
  if (!shop) notFound();
  const lang = await pageLang();
  const copy = buyerBookingCopy(lang);
  const booking = await loadConfirmedBooking({
    slug,
    sessionId: query.session_id,
    bookingRef: query.booking_ref,
  });

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        ← {copy.backToShop}
      </Link>
      <div className="mt-6">
        <ConfirmedCard
          slug={shop.slug}
          lang={lang}
          sessionId={query.session_id ?? null}
          bookingRef={query.booking_ref ?? null}
          initial={booking}
        />
      </div>
      <LegalFooter lang={lang} className="mt-10 px-0" />
    </div>
  );
}
