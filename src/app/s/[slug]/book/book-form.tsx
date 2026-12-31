"use client";

import { useEffect, useMemo, useState } from "react";

import { buyerBookingCopy } from "@/lib/bookings/buyer-copy";
import { cancellationPolicyLine } from "@/lib/bookings/policy-copy";
import type { PublicBookingService } from "@/lib/bookings/public-shop";
import type { DaySlots } from "@/lib/bookings/types";
import { formatGbpPence } from "@/lib/money/gbp";
import { formatPence } from "@/lib/orders/display";
import { formatShopDateTime, formatShopTime } from "@/lib/bookings/seller-time";

export function BookForm({
  slug,
  lang,
  timezone,
  services,
  freeCancelHours,
  policyNote,
  quoteRef,
  quoteToken,
  initialName,
  initialPhone,
}: {
  slug: string;
  lang: "en" | "fr";
  timezone: string;
  services: PublicBookingService[];
  freeCancelHours: number;
  policyNote: string | null;
  quoteRef?: string;
  quoteToken?: string;
  initialName?: string;
  initialPhone?: string;
}) {
  const copy = buyerBookingCopy(lang);
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const [days, setDays] = useState<DaySlots[]>([]);
  const [date, setDate] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [name, setName] = useState(initialName ?? "");
  const [phone, setPhone] = useState(initialPhone ?? "");
  const money = (pence: number) => (quoteRef ? formatGbpPence(pence, lang) : formatPence(pence));
  const quoteQuery =
    quoteRef && quoteToken
      ? `&quoteRef=${encodeURIComponent(quoteRef)}&quoteToken=${encodeURIComponent(quoteToken)}`
      : "";
  const [note, setNote] = useState("");
  const [dueNowPence, setDueNowPence] = useState<number | null>(null);
  const [balancePence, setBalancePence] = useState(0);
  const [pricePence, setPricePence] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const service = services.find((row) => row.id === serviceId) ?? services[0];
  const browserTz =
    typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : timezone;
  const showTz = browserTz && browserTz !== timezone;

  useEffect(() => {
    if (!serviceId) return;
    let cancelled = false;
    setLoadingSlots(true);
    setError(null);
    fetch(`/api/s/${encodeURIComponent(slug)}/book/slots?serviceId=${encodeURIComponent(quoteRef ? "" : serviceId)}${quoteQuery}`)
      .then(async (response) => {
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          days?: DaySlots[];
        };
        if (!response.ok || !body.ok) {
          throw new Error(body.error || copy.loadError);
        }
        if (cancelled) return;
        const nextDays = body.days ?? [];
        setDays(nextDays);
        setDate((current) =>
          nextDays.some((day) => day.date === current) ? current : (nextDays[0]?.date ?? ""),
        );
        setStartsAt("");
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : copy.loadError);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });
    return () => {
      cancelled = true;
    };
  }, [copy.loadError, serviceId, slug]);

  const daySlots = useMemo(
    () => days.find((day) => day.date === date)?.slots ?? [],
    [date, days],
  );

  useEffect(() => {
    if (!service) return;
    setDueNowPence(service.payNowPence);
    setPricePence(service.pricePence);
    setBalancePence(Math.max(0, service.pricePence - service.payNowPence));
  }, [service]);

  useEffect(() => {
    if (!serviceId || phone.trim().length < 8) return;
    const handle = window.setTimeout(() => {
      void fetch(`/api/s/${encodeURIComponent(slug)}/book/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId: quoteRef ? "" : serviceId,
          phone,
          quoteRef,
          quoteToken,
        }),
      })
        .then(async (response) => {
          const body = (await response.json()) as {
            ok?: boolean;
            dueNowPence?: number;
            balancePence?: number;
            pricePence?: number;
          };
          if (!response.ok || !body.ok) return;
          if (typeof body.dueNowPence === "number") setDueNowPence(body.dueNowPence);
          if (typeof body.balancePence === "number") setBalancePence(body.balancePence);
          if (typeof body.pricePence === "number") setPricePence(body.pricePence);
        })
        .catch(() => {});
    }, 400);
    return () => window.clearTimeout(handle);
  }, [phone, serviceId, slug]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!serviceId || !startsAt) {
      setError(copy.pickSlotFirst);
      return;
    }
    if (!name.trim()) {
      setError(copy.nameRequired);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/s/${encodeURIComponent(slug)}/book`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId: quoteRef ? "" : serviceId,
          startsAt,
          name,
          phone,
          note,
          lang,
          quoteRef,
          quoteToken,
        }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        error?: string;
        checkoutUrl?: string | null;
        confirmed?: boolean;
        bookingRef?: string;
        slots?: DaySlots[];
      };
      if (!response.ok || !body.ok) {
        if (body.slots) {
          const refreshed = body.slots.filter((day) => day.slots.length > 0);
          setDays(refreshed);
        }
        throw new Error(body.error || copy.loadError);
      }
      if (body.confirmed && body.bookingRef) {
        window.location.href = `/s/${slug}/book/confirmed?booking_ref=${encodeURIComponent(body.bookingRef)}`;
        return;
      }
      if (body.checkoutUrl) {
        window.location.href = body.checkoutUrl;
        return;
      }
      throw new Error(copy.loadError);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.loadError);
      setSubmitting(false);
    }
  }

  const due = dueNowPence ?? service?.payNowPence ?? 0;

  return (
    <form className="space-y-6" onSubmit={(event) => void onSubmit(event)}>
      {quoteRef ? null : (
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{copy.pickService}</legend>
        {services.map((row) => (
          <label
            key={row.id}
            className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[12px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-3"
          >
            <input
              type="radio"
              name="service"
              className="mt-1"
              checked={serviceId === row.id}
              onChange={() => {
                setServiceId(row.id);
                setStartsAt("");
              }}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{row.name}</span>
              <span className="block text-sm text-[var(--tf-text-secondary)]">
                {copy.minutes(row.durationMinutes)} · {formatPence(row.pricePence)}
              </span>
              <span className="block font-sans text-sm tabular-nums">
                {copy.payNow(formatPence(row.payNowPence))}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium">{copy.pickDate}</p>
        {loadingSlots ? (
          <p className="text-sm text-[var(--tf-text-secondary)]">{copy.working}</p>
        ) : days.length === 0 ? (
          <p className="text-sm text-[var(--tf-text-secondary)]">{copy.noDates}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {days.map((day) => (
              <button
                key={day.date}
                type="button"
                onClick={() => {
                  setDate(day.date);
                  setStartsAt("");
                }}
                className={`min-h-11 rounded-full border px-3 text-sm ${
                  date === day.date
                    ? "border-[var(--copalla-navy)] bg-[var(--tf-highlight-bg)]"
                    : "border-[var(--tf-border)] bg-[var(--tf-bg-surface)]"
                }`}
              >
                {day.date}
              </button>
            ))}
          </div>
        )}
      </div>

      {date ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">{copy.pickTime}</p>
          {showTz ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">{copy.timesIn(timezone)}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {daySlots.map((slot) => (
              <button
                key={slot}
                type="button"
                onClick={() => setStartsAt(slot)}
                className={`min-h-11 rounded-full border px-3 font-sans text-sm tabular-nums ${
                  startsAt === slot
                    ? "border-[var(--copalla-navy)] bg-[var(--tf-highlight-bg)]"
                    : "border-[var(--tf-border)] bg-[var(--tf-bg-surface)]"
                }`}
              >
                {formatShopTime(slot, timezone)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="space-y-3">
        <p className="text-sm font-medium">{copy.yourDetails}</p>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{copy.name}</span>
          <input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-11 w-full rounded-[12px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 text-sm"
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{copy.phone}</span>
          <input
            required
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="07700 900000"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            className="h-11 w-full rounded-[12px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 text-sm"
          />
          <span className="block text-sm text-[var(--tf-text-secondary)]">{copy.phoneHint}</span>
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">{copy.note}</span>
          <textarea
            maxLength={300}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className="min-h-20 w-full rounded-[12px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-2 text-sm"
          />
          <span className="block text-sm text-[var(--tf-text-secondary)]">{copy.noteHint}</span>
        </label>
      </div>

      {service && startsAt ? (
        <div className="space-y-2 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-4">
          <p className="text-sm font-medium">{copy.summary}</p>
          <p>{service.name}</p>
          <p className="font-sans text-sm tabular-nums">
            {formatShopDateTime(startsAt, timezone, lang)}
          </p>
          <p className="font-sans tabular-nums">{money(pricePence)}</p>
          <p className="font-sans tabular-nums">
            {copy.dueNow} {money(due)}
          </p>
          {balancePence > 0 ? (
            <p className="font-sans text-sm tabular-nums">
              {copy.balanceAtAppointment(money(balancePence))}
            </p>
          ) : null}
          <p className="text-sm text-[var(--tf-text-secondary)]">
            {cancellationPolicyLine(freeCancelHours, lang)}
          </p>
          {policyNote ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">{policyNote}</p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="rounded-[12px] border border-tradeflow-status-danger-border bg-tradeflow-status-danger px-3 py-2 text-sm text-tradeflow-status-danger-text">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting || !startsAt}
        className="tf-checkout-pay flex min-h-11 w-full items-center justify-center rounded-full px-3 text-sm font-semibold disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        {submitting
          ? copy.working
          : due <= 0
            ? copy.confirmBooking
            : copy.payToConfirm(money(due))}
      </button>
    </form>
  );
}
