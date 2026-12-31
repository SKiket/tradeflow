"use client";

import { useState } from "react";

import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import type { PublicManageBooking } from "@/lib/bookings/manage";
import { formatPence } from "@/lib/orders/display";

export function ManageClient({
  slug,
  bookingRef,
  token,
  initial,
}: {
  slug: string;
  bookingRef: string;
  token: string;
  initial: PublicManageBooking;
}) {
  const copy = buyerBookingCopy(initial.lang);
  const [booking, setBooking] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(initial.status === "cancelled");
  const [refundPence, setRefundPence] = useState(initial.refundedPence);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  async function cancel() {
    setWorking(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/s/${encodeURIComponent(slug)}/book/manage/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ref: bookingRef, t: token }),
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        refundPence?: number;
        error?: string;
      };
      if (!response.ok || !body.ok) {
        throw new Error(body.error || copy.loadError);
      }
      setRefundPence(Number(body.refundPence ?? 0));
      setDone(true);
      setBooking((current) => ({ ...current, status: "cancelled", cancellable: false }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.loadError);
    } finally {
      setWorking(false);
    }
  }

  if (done || booking.status === "cancelled") {
    return (
      <div className="space-y-3 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6">
        <p className="font-[family-name:var(--font-heading)] text-xl font-semibold">
          {copy.cancelledTitle}
        </p>
        {booking.serviceName ? <p>{booking.serviceName}</p> : null}
        <p className="font-sans text-sm tabular-nums">{booking.whenLabel}</p>
        <p className="font-sans tabular-nums">
          {refundPence > 0 ? copy.refunded(formatPence(refundPence)) : copy.noRefund}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-6">
      {booking.serviceName ? <p>{booking.serviceName}</p> : null}
      <p className="font-sans text-sm tabular-nums">{booking.whenLabel}</p>
      <p className="font-sans text-sm tabular-nums">
        {copy.bookingRef}: {booking.bookingRef}
      </p>
      <p className="font-sans tabular-nums">
        {copy.paid} {formatPence(booking.paidPence)}
      </p>
      {booking.balancePence > 0 ? (
        <p className="font-sans text-sm tabular-nums">
          {copy.balance} {formatPence(booking.balancePence)}
        </p>
      ) : null}

      {!booking.cancellable ? (
        <p className="text-sm text-[var(--tf-text-secondary)]">{copy.cannotCancel}</p>
      ) : confirming ? (
        <div className="space-y-3">
          <p className="text-sm">{booking.warning}</p>
          {booking.policyNote ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">{booking.policyNote}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="inline-flex min-h-11 items-center rounded-full bg-[var(--tf-cta-bg)] px-4 text-sm font-medium text-[var(--tf-text-on-amber)]"
              disabled={working}
              onClick={() => void cancel()}
            >
              {working ? copy.working : copy.confirmCancel}
            </button>
            <button
              type="button"
              className="inline-flex min-h-11 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm"
              onClick={() => setConfirming(false)}
            >
              {copy.keepBooking}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm"
          onClick={() => setConfirming(true)}
        >
          {copy.cancelBooking}
        </button>
      )}
      {error ? <p className="text-sm text-tradeflow-status-danger-text">{error}</p> : null}
    </div>
  );
}
