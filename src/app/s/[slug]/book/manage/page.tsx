import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LegalFooter } from "@/components/brand/legal-footer";
import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import { loadManageBooking } from "@/lib/bookings/manage";
import {
  bookingRefParam,
  hasBookingManageAccess,
} from "@/lib/bookings/manage-token";
import { loadPublicBookingShop } from "@/lib/bookings/public-shop";
import { limitBookingManage } from "@/lib/rate-limit";

import { ManageClient } from "./manage-client";

export const dynamic = "force-dynamic";

interface ManagePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ref?: string; t?: string }>;
}

export async function generateMetadata({
  params,
}: ManagePageProps): Promise<Metadata> {
  const { slug } = await params;
  const shop = await loadPublicBookingShop(slug);
  if (!shop) return { title: "Booking" };
  return { title: `Booking · ${shop.name}` };
}

export default async function BookingManagePage({
  params,
  searchParams,
}: ManagePageProps) {
  await connection();
  const { slug } = await params;
  const query = await searchParams;
  const shop = await loadPublicBookingShop(slug);
  if (!shop) notFound();

  const bookingRef = bookingRefParam(query.ref);
  const token = typeof query.t === "string" ? query.t : "";
  const headerList = await headers();
  const limited = await limitBookingManage({ headers: headerList }, bookingRef, "page");
  if (limited) {
    return (
      <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
        <p className="text-sm">{await limited.text()}</p>
        <LegalFooter lang="en" className="mt-10 px-0" />
      </div>
    );
  }

  const allowed = await hasBookingManageAccess({ slug, bookingRef, token });
  if (!allowed) notFound();

  const booking = await loadManageBooking({ slug, bookingRef });
  if (!booking) notFound();
  const copy = buyerBookingCopy(booking.lang);

  return (
    <div data-tf-surface="storefront" className="mx-auto min-h-full max-w-lg px-4 py-8">
      <Link
        href={`/s/${shop.slug}`}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        ← {copy.backToShop}
      </Link>
      <h1 className="tf-page-heading mt-4">{shop.name}</h1>
      <div className="mt-6">
        <ManageClient
          slug={shop.slug}
          bookingRef={booking.bookingRef}
          token={token}
          initial={booking}
        />
      </div>
      <LegalFooter lang={booking.lang} className="mt-10 px-0" />
    </div>
  );
}
