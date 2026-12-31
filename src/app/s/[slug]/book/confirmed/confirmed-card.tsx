"use client";

import { useEffect, useState } from "react";

import Link from "next/link";

import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import type { PublicConfirmedBooking } from "@/lib/bookings/confirmed";
import { cancellationPolicyLine } from "@/lib/bookings/policy-copy";
import { formatShopDateTime } from "@/lib/bookings/seller-time";
import { formatPence } from "@/lib/orders/display";

export function ConfirmedCard({
  slug,
  lang,
  sessionId,
  bookingRef,
  initial,
}: {
  slug: string;
  lang: "en" | "fr";
  sessionId: string | null;
  bookingRef: string | null;
  initial: PublicConfirmedBooking | null;
}) {
  const copy = buyerBookingCopy(lang);
  const [booking, setBooking] = useState(initial);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!booking || booking.status !== "processing") return;
    if (tries >= 8) return;
    const handle = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (sessionId) params.set("session_id", sessionId);
      if (bookingRef) params.set("booking_ref", bookingRef);
      void fetch(`/api/s/${encodeURIComponent(slug)}/book/status?${params.toString()}`)
        .then(async (response) => {
          const body = (await response.json()) as {
            ok?: boolean;
            booking?: PublicConfirmedBooking;
          };
          if (body.ok && body.booking) setBooking(body.booking);
        })
        .catch(() => {})
        .finally(() => setTries((n) => n + 1));
    }, 1500);
    return () => window.clearTimeout(handle);
  }, [booking, bookingRef, sessionId, slug, tries]);

  if (!booking) {
    return (
      <div className="rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-12 text-center">
        <p className="text-base font-semibold">{copy.paymentPending}</p>
      </div>
    );
  }

  if (booking.status === "processing") {
    return (
      <div className="rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-12 text-center">
        <p className="text-base font-semibold">
          {tries >= 8 ? copy.paymentPending : copy.paymentProcessing}
        </p>
      </div>
    );
  }

  if (booking.status !== "confirmed") {
    return (
      <div className="rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-12 text-center">
        <p className="text-base font-semibold">{copy.bookingUnavailable}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6">
      <p className="font-[family-name:var(--font-heading)] text-xl font-semibold">
        {copy.youreBooked}
      </p>
      {booking.serviceName ? <p>{booking.serviceName}</p> : null}
      {booking.startsAt ? (
        <p className="font-sans text-sm tabular-nums">
          {formatShopDateTime(booking.startsAt, booking.timezone, lang)}
        </p>
      ) : null}
      {booking.bookingRef ? (
        <p className="font-sans text-sm tabular-nums">
          {copy.bookingRef}: {booking.bookingRef}
        </p>
      ) : null}
      <p className="font-sans tabular-nums">
        {copy.paid} {formatPence(booking.paidPence)}
      </p>
      {booking.balancePence > 0 ? (
        <p className="font-sans text-sm tabular-nums">
          {copy.balance} {formatPence(booking.balancePence)}
        </p>
      ) : null}
      <p className="text-sm text-[var(--tf-text-secondary)]">
        {cancellationPolicyLine(booking.freeCancelHours, lang)}
      </p>
      {booking.policyNote ? (
        <p className="text-sm text-[var(--tf-text-secondary)]">{booking.policyNote}</p>
      ) : null}
      {booking.managePath ? (
        <Link
          href={booking.managePath}
          className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
        >
          {copy.manageBooking}
        </Link>
      ) : null}
    </div>
  );
}
