"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { availableSlots } from "@/lib/bookings/availability";
import { bookingsCopy, type BookingsCopy } from "@/lib/bookings/copy";
import {
  formatShopDayHeading,
  formatShopTime,
  shopYmd,
} from "@/lib/bookings/seller-time";
import {
  bookingStatusLabel,
  bookingStatusTone,
  canTransitionBooking,
} from "@/lib/bookings/status";
import { openingHoursRowToEngine } from "@/lib/bookings/types";
import { updateSellerBookingNotes, updateSellerBookingStatus } from "@/lib/bookings/update-status";
import { addCalendarDays } from "@/lib/orders/delivery-estimate";
import { formatPence } from "@/lib/orders/display";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

export type DiaryService = {
  id: string;
  name: string;
  duration_minutes: number;
  buffer_minutes: number;
  price_pence: number;
};

export type DiaryBooking = {
  id: string;
  service_id: string;
  customer_id: string | null;
  buyer_name: string | null;
  buyer_phone_e164: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  price_pence_snapshot: number;
  paid_pence: number;
  booking_ref: string;
  notes: string | null;
  hold_expires_at?: string | null;
  cancelled_by?: string | null;
  refund_status?: string | null;
  refunded_pence?: number | null;
  refund_failed_reason?: string | null;
  service_name?: string;
};

export function DiaryClient({
  lang,
  businessId,
  timezone,
  date,
  today,
  week,
  services,
  hours,
  timeOff,
  bookings,
  customers,
  hasHours,
  slotStepMinutes,
  maxAdvanceDays,
  autoRefundCount = 0,
  reversalFailedCount = 0,
  refundFailedCount = 0,
}: {
  lang: "en" | "fr";
  businessId: string;
  timezone: string;
  date: string;
  today: string;
  week: string[];
  services: DiaryService[];
  hours: { weekday: number; opens: string; closes: string }[];
  timeOff: { starts_at: string; ends_at: string; reason: string | null }[];
  bookings: DiaryBooking[];
  customers: { id: string; name: string | null; phone_e164: string }[];
  hasHours: boolean;
  slotStepMinutes: number;
  maxAdvanceDays: number;
  autoRefundCount?: number;
  reversalFailedCount?: number;
  refundFailedCount?: number;
}) {
  const copy = bookingsCopy(lang);
  const router = useRouter();
  const [selected, setSelected] = useState<DiaryBooking | null>(null);
  const [creating, setCreating] = useState(false);
  const [reschedule, setReschedule] = useState(false);
  const dayBookings = bookings.filter((row) => shopYmd(new Date(row.starts_at), timezone) === date);
  const needsSetup = services.length === 0 || !hasHours;

  function go(next: string) {
    router.push(`/dashboard/bookings?date=${next}`);
  }

  return (
    <div className="space-y-4">
      {reversalFailedCount > 0 ? (
        <p className="rounded-xl border border-tradeflow-status-attention-border bg-tradeflow-status-attention px-3 py-2 text-sm text-tradeflow-status-attention-text">
          {copy.reversalFailedBanner}
        </p>
      ) : null}
      {autoRefundCount > 0 ? (
        <p className="rounded-xl border border-tradeflow-status-attention-border bg-tradeflow-status-attention px-3 py-2 text-sm text-tradeflow-status-attention-text">
          {copy.autoRefundBanner}
        </p>
      ) : null}
      {refundFailedCount > 0 ? (
        <p className="rounded-xl border border-tradeflow-status-attention-border bg-tradeflow-status-attention px-3 py-2 text-sm text-tradeflow-status-attention-text">
          {copy.refundFailedBanner}
        </p>
      ) : null}
      {needsSetup ? (
        <div className="rounded-xl border p-4">
          <p className="font-medium">{copy.checklistTitle}</p>
          <ul className="mt-2 space-y-2 text-sm">
            {services.length === 0 ? (
              <li>
                <Link className="underline" href="/dashboard/bookings/services">
                  {copy.addFirstService}
                </Link>
              </li>
            ) : (
              <li>{copy.checklistServices}</li>
            )}
            {!hasHours ? (
              <li>
                <Link className="underline" href="/dashboard/bookings/hours">
                  {copy.setHours}
                </Link>
              </li>
            ) : (
              <li>{copy.checklistHours}</li>
            )}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="min-h-11" onClick={() => go(addCalendarDays(date, -1))}>
          {copy.prev}
        </Button>
        <Button variant="outline" className="min-h-11" onClick={() => go(today)}>
          {copy.today}
        </Button>
        <Button variant="outline" className="min-h-11" onClick={() => go(addCalendarDays(date, 1))}>
          {copy.next}
        </Button>
        <p className="text-sm font-medium">{formatShopDayHeading(date, timezone, lang)}</p>
        <Button className="ml-auto min-h-11" onClick={() => setCreating(true)} disabled={services.length === 0}>
          {copy.newBooking}
        </Button>
      </div>

      <div className="md:hidden">
        <DayList
          copy={copy}
          timezone={timezone}
          date={date}
          hours={hours}
          timeOff={timeOff}
          bookings={dayBookings}
          onSelect={setSelected}
        />
      </div>
      <div className="hidden md:grid md:grid-cols-7 md:gap-2">
        {week.map((ymd) => (
          <button
            key={ymd}
            type="button"
            className={cn(
              "min-h-11 rounded-xl border p-2 text-left",
              ymd === date ? "border-[var(--copalla-navy)]" : "",
            )}
            onClick={() => go(ymd)}
          >
            <p className="text-xs font-medium">{formatShopDayHeading(ymd, timezone, lang)}</p>
            <ul className="mt-2 space-y-1">
              {bookings
                .filter((row) => shopYmd(new Date(row.starts_at), timezone) === ymd)
                .map((row) => (
                  <li key={row.id}>
                    <span
                      className="block rounded-lg bg-muted px-2 py-1 text-xs"
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelected(row);
                      }}
                    >
                      {formatShopTime(row.starts_at, timezone)} {row.buyer_name}
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {row.status === "pending_payment" && row.hold_expires_at
                          ? copy.pendingHold(formatShopTime(row.hold_expires_at, timezone))
                          : bookingStatusLabel(row.status)}
                      </span>
                      <span className="block font-sans text-[11px] tabular-nums text-muted-foreground">
                        {row.paid_pence > 0
                          ? copy.paidOf(formatPence(row.paid_pence), formatPence(row.price_pence_snapshot))
                          : copy.notPaidOnline}
                      </span>
                      {row.paid_pence > 0 && row.paid_pence < row.price_pence_snapshot ? (
                        <span className="block font-sans text-[11px] tabular-nums text-muted-foreground">
                          {copy.balanceDue(formatPence(row.price_pence_snapshot - row.paid_pence))}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
            </ul>
          </button>
        ))}
      </div>

      {selected ? (
        <BookingPanel
          copy={copy}
          lang={lang}
          businessId={businessId}
          timezone={timezone}
          booking={selected}
          services={services}
          hours={hours}
          timeOff={timeOff}
          bookings={bookings}
          slotStepMinutes={slotStepMinutes}
          maxAdvanceDays={maxAdvanceDays}
          reschedule={reschedule}
          onReschedule={() => setReschedule(true)}
          onClose={() => {
            setSelected(null);
            setReschedule(false);
          }}
          onChanged={() => {
            setSelected(null);
            setReschedule(false);
            router.refresh();
          }}
        />
      ) : null}

      {creating ? (
        <BookingForm
          copy={copy}
          timezone={timezone}
          date={date}
          services={services}
          hours={hours}
          timeOff={timeOff}
          bookings={bookings}
          customers={customers}
          slotStepMinutes={slotStepMinutes}
          maxAdvanceDays={maxAdvanceDays}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function DayList({
  copy,
  timezone,
  date,
  hours,
  timeOff,
  bookings,
  onSelect,
}: {
  copy: BookingsCopy;
  timezone: string;
  date: string;
  hours: { weekday: number; opens: string; closes: string }[];
  timeOff: { starts_at: string; ends_at: string; reason: string | null }[];
  bookings: DiaryBooking[];
  onSelect: (booking: DiaryBooking) => void;
}) {
  const weekday = (() => {
    const [y, m, d] = date.split("-").map(Number);
    const utc = new Date(Date.UTC(y, m - 1, d));
    const day = utc.getUTCDay();
    return day === 0 ? 6 : day - 1;
  })();
  const dayHours = hours.filter((row) => row.weekday === weekday);
  const dayOff = timeOff.filter((row) => shopYmd(new Date(row.starts_at), timezone) <= date && shopYmd(new Date(row.ends_at), timezone) >= date);

  return (
    <div className="space-y-3">
      <div className="rounded-xl border bg-muted/40 p-3 text-sm">
        {dayHours.length === 0 ? copy.closed : dayHours.map((row) => `${String(row.opens).slice(0, 5)}–${String(row.closes).slice(0, 5)}`).join(", ")}
        {dayOff.length ? ` · ${copy.timeOff}` : ""}
      </div>
      {bookings.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.noBookings}</p>
      ) : (
        <ul className="space-y-2">
          {bookings.map((row, index) => {
            const prev = bookings[index - 1];
            const gap =
              prev && Date.parse(row.starts_at) > Date.parse(prev.ends_at)
                ? `${formatShopTime(prev.ends_at, timezone)}–${formatShopTime(row.starts_at, timezone)}`
                : null;
            return (
              <li key={row.id}>
                {gap ? <p className="px-1 py-2 text-xs text-muted-foreground">{gap}</p> : null}
                <button
                  type="button"
                  className="flex min-h-11 w-full flex-col rounded-xl border p-3 text-left"
                  onClick={() => onSelect(row)}
                >
                  <span className="font-sans text-sm tabular-nums">
                    {formatShopTime(row.starts_at, timezone)}–{formatShopTime(row.ends_at, timezone)}
                  </span>
                  <span className="font-medium">{row.service_name}</span>
                  <span className="text-sm">
                    {row.buyer_name} {row.buyer_phone_e164}
                  </span>
                  <span className={cn("mt-1 inline-flex w-fit rounded-full px-2 py-0.5 text-[11px] font-bold", row.status === "pending_payment" ? "" : "uppercase", bookingStatusTone(row.status))}>
                    {row.status === "pending_payment" && row.hold_expires_at
                      ? copy.pendingHold(formatShopTime(row.hold_expires_at, timezone))
                      : bookingStatusLabel(row.status)}
                  </span>
                  <span className="font-sans text-sm tabular-nums">
                    {row.paid_pence > 0
                      ? copy.paidOf(formatPence(row.paid_pence), formatPence(row.price_pence_snapshot))
                      : copy.notPaidOnline}
                  </span>
                  {row.paid_pence > 0 && row.paid_pence < row.price_pence_snapshot ? (
                    <span className="font-sans text-sm tabular-nums">
                      {copy.balanceDue(formatPence(row.price_pence_snapshot - row.paid_pence))}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function BookingPanel({
  copy,
  lang,
  businessId,
  timezone,
  booking,
  services,
  hours,
  timeOff,
  bookings,
  slotStepMinutes,
  maxAdvanceDays,
  reschedule,
  onReschedule,
  onClose,
  onChanged,
}: {
  copy: BookingsCopy;
  lang: "en" | "fr";
  businessId: string;
  timezone: string;
  booking: DiaryBooking;
  services: DiaryService[];
  hours: { weekday: number; opens: string; closes: string }[];
  timeOff: { starts_at: string; ends_at: string; reason: string | null }[];
  bookings: DiaryBooking[];
  slotStepMinutes: number;
  maxAdvanceDays: number;
  reschedule: boolean;
  onReschedule: () => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [notes, setNotes] = useState(booking.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const phone = booking.buyer_phone_e164 ?? "";
  const wa = phone.replace(/^\+/, "");
  const open = canTransitionBooking(booking.status, "completed");

  async function setStatus(status: "completed" | "no_show" | "cancelled") {
    if (status === "no_show") {
      const message =
        booking.paid_pence > 0 ? copy.noShowConfirm : copy.markNoShow;
      if (!window.confirm(message)) return;
    }
    if (status === "cancelled") {
      const message =
        booking.paid_pence > 0
          ? copy.cancelRefundConfirm(formatPence(booking.paid_pence))
          : copy.cancelNoRefund;
      if (!window.confirm(message)) return;
      const response = await fetch(`/api/dashboard/bookings/${booking.id}/cancel`, {
        method: "POST",
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(payload.error ?? copy.loadError);
        return;
      }
      onChanged();
      return;
    }
    const result = await updateSellerBookingStatus(createClient(), {
      businessId,
      bookingId: booking.id,
      status,
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onChanged();
  }

  async function retryRefund() {
    const response = await fetch(`/api/dashboard/bookings/${booking.id}/retry-refund`, {
      method: "POST",
    });
    const payload = (await response.json()) as { error?: string };
    if (!response.ok) {
      setError(payload.error ?? copy.refundFailed);
      return;
    }
    onChanged();
  }

  async function saveNotes() {
    const result = await updateSellerBookingNotes(createClient(), {
      businessId,
      bookingId: booking.id,
      notes,
    });
    if (!result.ok) setError(result.error);
  }

  return (
    <div className="rounded-xl border p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-sans text-sm tabular-nums">
            {formatShopTime(booking.starts_at, timezone)}–{formatShopTime(booking.ends_at, timezone)}
          </p>
          <p className="font-medium">{booking.service_name}</p>
          <p>{booking.buyer_name}</p>
          <p className="text-sm">{phone}</p>
          <p className="mt-1 text-sm">
            {booking.status === "pending_payment" && booking.hold_expires_at
              ? copy.pendingHold(formatShopTime(booking.hold_expires_at, timezone))
              : booking.status === "cancelled" && booking.cancelled_by === "buyer"
                ? copy.cancelledByCustomer
                : booking.status === "cancelled" && booking.cancelled_by === "seller"
                  ? copy.cancelledByYou
                  : bookingStatusLabel(booking.status)}
          </p>
          {booking.refund_status === "failed" ? (
            <p className="text-sm text-destructive">
              {copy.refundFailed}
              {booking.refund_failed_reason ? `: ${booking.refund_failed_reason}` : ""}
            </p>
          ) : null}
          <p className="font-sans text-sm tabular-nums">
            {booking.paid_pence > 0
              ? copy.paidOf(formatPence(booking.paid_pence), formatPence(booking.price_pence_snapshot))
              : copy.notPaidOnline}
          </p>
          {booking.paid_pence > 0 && booking.paid_pence < booking.price_pence_snapshot ? (
            <p className="font-sans text-sm tabular-nums">
              {copy.balanceDue(formatPence(booking.price_pence_snapshot - booking.paid_pence))}
            </p>
          ) : null}
        </div>
        <Button variant="outline" className="min-h-11" onClick={onClose}>
          {copy.cancel}
        </Button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {phone ? (
          <>
            <a className="inline-flex min-h-11 items-center rounded-full border px-4 text-sm" href={`tel:${phone}`}>
              {copy.call}
            </a>
            <a
              className="inline-flex min-h-11 items-center rounded-full border px-4 text-sm"
              href={`https://wa.me/${wa}`}
              target="_blank"
              rel="noreferrer"
            >
              {copy.whatsapp}
            </a>
          </>
        ) : null}
      </div>
      <div className="mt-3 space-y-1.5">
        <Label htmlFor="booking-notes">{copy.notes}</Label>
        <textarea
          id="booking-notes"
          className="flex min-h-24 w-full rounded-lg border px-3 py-2 text-sm"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
        <Button variant="outline" className="min-h-11" onClick={() => void saveNotes()}>
          {copy.save}
        </Button>
      </div>
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
      {booking.refund_status === "failed" ? (
        <Button variant="outline" className="mt-3 min-h-11" onClick={() => void retryRefund()}>
          {copy.retryRefund}
        </Button>
      ) : null}
      {open ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button className="min-h-11" onClick={() => void setStatus("completed")}>
            {copy.markCompleted}
          </Button>
          <Button variant="outline" className="min-h-11" onClick={() => void setStatus("no_show")}>
            {copy.markNoShow}
          </Button>
          <Button variant="outline" className="min-h-11" onClick={() => void setStatus("cancelled")}>
            {copy.cancel}
          </Button>
          <Button variant="outline" className="min-h-11" onClick={onReschedule}>
            {copy.reschedule}
          </Button>
        </div>
      ) : null}
      {reschedule ? (
        <div className="mt-4">
          <BookingForm
            copy={copy}
            timezone={timezone}
            date={shopYmd(new Date(booking.starts_at), timezone)}
            services={services.filter((row) => row.id === booking.service_id)}
            hours={hours}
            timeOff={timeOff}
            bookings={bookings.filter((row) => row.id !== booking.id)}
            customers={[]}
            existing={booking}
            slotStepMinutes={slotStepMinutes}
            maxAdvanceDays={maxAdvanceDays}
            onClose={onClose}
            onSaved={onChanged}
          />
        </div>
      ) : null}
      <p className="sr-only">{lang}</p>
    </div>
  );
}

function BookingForm({
  copy,
  timezone,
  date,
  services,
  hours,
  timeOff,
  bookings,
  customers,
  existing,
  slotStepMinutes,
  maxAdvanceDays,
  onClose,
  onSaved,
}: {
  copy: BookingsCopy;
  timezone: string;
  date: string;
  services: DiaryService[];
  hours: { weekday: number; opens: string; closes: string }[];
  timeOff: { starts_at: string; ends_at: string; reason: string | null }[];
  bookings: DiaryBooking[];
  customers: { id: string; name: string | null; phone_e164: string }[];
  existing?: DiaryBooking;
  slotStepMinutes: number;
  maxAdvanceDays: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [serviceId, setServiceId] = useState(existing?.service_id ?? services[0]?.id ?? "");
  const [day, setDay] = useState(date);
  const [slot, setSlot] = useState("");
  const [query, setQuery] = useState("");
  const [customerId, setCustomerId] = useState(existing?.customer_id ?? "");
  const [name, setName] = useState(existing?.buyer_name ?? "");
  const [phone, setPhone] = useState(existing?.buyer_phone_e164 ?? "");
  const [override, setOverride] = useState(false);
  const [customTime, setCustomTime] = useState("09:00");
  const [sendConfirmation, setSendConfirmation] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const service = services.find((row) => row.id === serviceId) ?? services[0];

  const slots = useMemo(() => {
    if (!service) return [];
    return (
      availableSlots({
        now: new Date(),
        timezone,
        service: { durationMinutes: service.duration_minutes, bufferMinutes: service.buffer_minutes },
        openingHours: hours.map((row) =>
          openingHoursRowToEngine({
            weekday: row.weekday as 0 | 1 | 2 | 3 | 4 | 5 | 6,
            opens: row.opens,
            closes: row.closes,
          }),
        ),
        timeOff: timeOff.map((row) => ({ startsAt: row.starts_at, endsAt: row.ends_at })),
        blockingBookings: bookings.map((row) => ({
          startsAt: row.starts_at,
          endsAt: row.ends_at,
          status: row.status === "completed" ? "confirmed" : row.status,
        })),
        minNoticeMinutes: 0,
        maxAdvanceDays,
        slotStepMinutes,
        fromDate: day,
        toDate: day,
      })[0]?.slots ?? []
    );
  }, [service, timezone, hours, timeOff, bookings, day, slotStepMinutes, maxAdvanceDays]);

  const matches = customers.filter((row) => {
    const hay = `${row.name ?? ""} ${row.phone_e164}`.toLowerCase();
    return query.trim() ? hay.includes(query.trim().toLowerCase()) : true;
  }).slice(0, 8);

  async function submit() {
    setError(null);
    const { localInputToUtcIso } = await import("@/lib/bookings/seller-time");
    const startIso = override ? localInputToUtcIso(day, customTime, timezone) : slot;
    if (!startIso) {
      setError("Choose a time.");
      return;
    }
    const url = existing
      ? `/api/dashboard/bookings/${existing.id}/reschedule`
      : "/api/dashboard/bookings";
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        existing
          ? { startsAt: startIso, overrideHours: override }
          : {
              serviceId,
              startsAt: startIso,
              customerId: customerId || null,
              buyerName: name,
              buyerPhone: phone,
              overrideHours: override,
              sendConfirmation,
            },
      ),
    });
    const payload = (await response.json()) as { error?: string };
    if (!response.ok) {
      setError(payload.error ?? copy.slotTaken);
      return;
    }
    onSaved();
  }

  return (
    <div className="space-y-3 rounded-xl border p-4">
      <h2 className="font-semibold">{existing ? copy.reschedule : copy.newBooking}</h2>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {!existing ? (
        <div className="space-y-1.5">
          <Label>{copy.pickService}</Label>
          <select
            className="flex min-h-11 w-full rounded-lg border px-3 text-sm"
            value={serviceId}
            onChange={(event) => setServiceId(event.target.value)}
          >
            {services.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="space-y-1.5">
        <Label>{copy.pickDate}</Label>
        <Input type="date" className="min-h-11" value={day} onChange={(event) => setDay(event.target.value)} />
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={override} onChange={(event) => setOverride(event.target.checked)} />
        {copy.override}
      </label>
      <p className="text-xs text-muted-foreground">{copy.overrideHint}</p>
      {override ? (
        <Input type="time" className="min-h-11" value={customTime} onChange={(event) => setCustomTime(event.target.value)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {slots.map((iso) => (
            <Button
              key={iso}
              type="button"
              variant={slot === iso ? "default" : "outline"}
              className="min-h-11"
              onClick={() => setSlot(iso)}
            >
              {formatShopTime(iso, timezone)}
            </Button>
          ))}
        </div>
      )}
      {!existing ? (
        <>
          <Input
            className="min-h-11"
            placeholder={copy.searchCustomers}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ul className="space-y-1">
            {matches.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className="min-h-11 w-full rounded-lg border px-3 text-left text-sm"
                  onClick={() => {
                    setCustomerId(row.id);
                    setName(row.name ?? "");
                    setPhone(row.phone_e164);
                  }}
                >
                  {row.name || row.phone_e164} · {row.phone_e164}
                </button>
              </li>
            ))}
          </ul>
          <Input className="min-h-11" placeholder={copy.customerName} value={name} onChange={(e) => setName(e.target.value)} />
          <Input className="min-h-11" placeholder={copy.customerPhone} value={phone} onChange={(e) => setPhone(e.target.value)} />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={sendConfirmation}
              onChange={(event) => setSendConfirmation(event.target.checked)}
            />
            {copy.sendConfirmation}
          </label>
        </>
      ) : null}
      <div className="flex gap-2">
        <Button className="min-h-11" onClick={() => void submit()}>
          {existing ? copy.reschedule : copy.createBooking}
        </Button>
        <Button variant="outline" className="min-h-11" onClick={onClose}>
          {copy.cancel}
        </Button>
      </div>
    </div>
  );
}
