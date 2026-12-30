"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { bookingsCopy } from "@/lib/bookings/copy";
import { friendlyBookingDbError } from "@/lib/bookings/errors";
import {
  overlappingConfirmedBookings,
  replaceProviderHours,
  type HoursIntervalInput,
} from "@/lib/bookings/hours";
import { formatShopDateTime, localInputToUtcIso } from "@/lib/bookings/seller-time";
import { createClient } from "@/lib/supabase/client";

export type HoursRow = {
  id: string;
  weekday: number;
  opens: string;
  closes: string;
};

export type TimeOffItem = {
  id: string;
  starts_at: string;
  ends_at: string;
  reason: string | null;
};

const WEEKDAYS_EN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKDAYS_FR = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

type DayState = { closed: boolean; intervals: { opens: string; closes: string }[] };

function daysFromRows(rows: HoursRow[]): DayState[] {
  return [0, 1, 2, 3, 4, 5, 6].map((weekday) => {
    const intervals = rows
      .filter((row) => row.weekday === weekday)
      .map((row) => ({ opens: String(row.opens).slice(0, 5), closes: String(row.closes).slice(0, 5) }));
    return { closed: intervals.length === 0, intervals: intervals.length ? intervals : [{ opens: "09:00", closes: "17:00" }] };
  });
}

export function HoursClient({
  lang,
  businessId,
  providerId,
  timezone,
  hours,
  timeOff,
  bookings,
}: {
  lang: "en" | "fr";
  businessId: string;
  providerId: string;
  timezone: string;
  hours: HoursRow[];
  timeOff: TimeOffItem[];
  bookings: {
    starts_at: string;
    ends_at: string;
    status: string;
    buyer_name: string | null;
    booking_ref: string;
  }[];
}) {
  const copy = bookingsCopy(lang);
  const router = useRouter();
  const weekdays = lang === "fr" ? WEEKDAYS_FR : WEEKDAYS_EN;
  const [days, setDays] = useState<DayState[]>(() => daysFromRows(hours));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [fromDate, setFromDate] = useState("");
  const [fromTime, setFromTime] = useState("09:00");
  const [toDate, setToDate] = useState("");
  const [toTime, setToTime] = useState("17:00");
  const [reason, setReason] = useState("");
  const [warning, setWarning] = useState<string[]>([]);

  const noHours = hours.length === 0;

  const intervals: HoursIntervalInput[] = useMemo(() => {
    const rows: HoursIntervalInput[] = [];
    days.forEach((day, weekday) => {
      if (day.closed) return;
      for (const interval of day.intervals) {
        rows.push({ weekday, opens: interval.opens, closes: interval.closes });
      }
    });
    return rows;
  }, [days]);

  async function saveHours() {
    setError(null);
    setSaved(false);
    const result = await replaceProviderHours(createClient(), {
      businessId,
      providerId,
      intervals,
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSaved(true);
    router.refresh();
  }

  function copyDay(from: number) {
    setDays((current) =>
      current.map((day, index) =>
        index === from ? day : { closed: current[from].closed, intervals: current[from].intervals.map((row) => ({ ...row })) },
      ),
    );
  }

  async function addTimeOff() {
    setError(null);
    setWarning([]);
    const startsAt = localInputToUtcIso(fromDate, fromTime, timezone);
    const endsAt = localInputToUtcIso(toDate, toTime, timezone);
    if (!startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) {
      setError("Enter a valid time-off range.");
      return;
    }
    const overlaps = overlappingConfirmedBookings(bookings, startsAt, endsAt);
    if (overlaps.length) {
      setWarning(
        overlaps.map(
          (row) =>
            `${row.booking_ref} ${row.buyer_name ?? ""} ${formatShopDateTime(row.starts_at, timezone)}`.trim(),
        ),
      );
    }
    const { error: insertError } = await createClient().from("time_off").insert({
      business_id: businessId,
      provider_id: null,
      starts_at: startsAt,
      ends_at: endsAt,
      reason: reason.trim() || null,
    });
    if (insertError) {
      setError(friendlyBookingDbError(insertError.message));
      return;
    }
    setReason("");
    router.refresh();
  }

  async function removeTimeOff(id: string) {
    const { error: deleteError } = await createClient()
      .from("time_off")
      .delete()
      .eq("id", id)
      .eq("business_id", businessId);
    if (deleteError) {
      setError(friendlyBookingDbError(deleteError.message));
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-8">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {saved ? <p className="text-sm">{copy.hoursSaved}</p> : null}
      {noHours ? (
        <p className="text-sm text-muted-foreground">{copy.setHours}</p>
      ) : null}

      <section className="space-y-4">
        {days.map((day, weekday) => (
          <div key={weekdays[weekday]} className="rounded-xl border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">{weekdays[weekday]}</h2>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={day.closed}
                  onChange={(event) =>
                    setDays((current) =>
                      current.map((row, index) =>
                        index === weekday ? { ...row, closed: event.target.checked } : row,
                      ),
                    )
                  }
                />
                {copy.closed}
              </label>
            </div>
            {day.closed ? null : (
              <div className="mt-3 space-y-2">
                {day.intervals.map((interval, intervalIndex) => (
                  <div key={intervalIndex} className="flex flex-wrap items-center gap-2">
                    <Input
                      type="time"
                      className="min-h-11 w-32"
                      value={interval.opens}
                      onChange={(event) =>
                        setDays((current) =>
                          current.map((row, index) =>
                            index === weekday
                              ? {
                                  ...row,
                                  intervals: row.intervals.map((item, i) =>
                                    i === intervalIndex ? { ...item, opens: event.target.value } : item,
                                  ),
                                }
                              : row,
                          ),
                        )
                      }
                    />
                    <span>–</span>
                    <Input
                      type="time"
                      className="min-h-11 w-32"
                      value={interval.closes}
                      onChange={(event) =>
                        setDays((current) =>
                          current.map((row, index) =>
                            index === weekday
                              ? {
                                  ...row,
                                  intervals: row.intervals.map((item, i) =>
                                    i === intervalIndex ? { ...item, closes: event.target.value } : item,
                                  ),
                                }
                              : row,
                          ),
                        )
                      }
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() =>
                        setDays((current) =>
                          current.map((row, index) =>
                            index === weekday
                              ? { ...row, intervals: row.intervals.filter((_, i) => i !== intervalIndex) }
                              : row,
                          ),
                        )
                      }
                    >
                      {copy.remove}
                    </Button>
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    onClick={() =>
                      setDays((current) =>
                        current.map((row, index) =>
                          index === weekday
                            ? { ...row, intervals: [...row.intervals, { opens: "14:00", closes: "18:00" }] }
                            : row,
                        ),
                      )
                    }
                  >
                    {copy.addInterval}
                  </Button>
                  <Button type="button" variant="outline" className="min-h-11" onClick={() => copyDay(weekday)}>
                    {copy.copyToOthers}
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
        <Button className="min-h-11" onClick={() => void saveHours()}>
          {copy.saveHours}
        </Button>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold">{copy.timeOff}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{copy.from}</Label>
            <div className="flex gap-2">
              <Input type="date" className="min-h-11" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <Input type="time" className="min-h-11" value={fromTime} onChange={(e) => setFromTime(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>{copy.to}</Label>
            <div className="flex gap-2">
              <Input type="date" className="min-h-11" value={toDate} onChange={(e) => setToDate(e.target.value)} />
              <Input type="time" className="min-h-11" value={toTime} onChange={(e) => setToTime(e.target.value)} />
            </div>
          </div>
        </div>
        <Input
          className="min-h-11"
          placeholder={copy.reason}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {warning.length ? (
          <div className="rounded-xl border border-tradeflow-status-warning-border bg-tradeflow-status-warning p-3 text-sm text-tradeflow-status-warning-text">
            <p>{copy.overlapWarning}</p>
            <ul className="mt-1 list-disc pl-5">
              {warning.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <Button className="min-h-11" onClick={() => void addTimeOff()}>
          {copy.addTimeOff}
        </Button>
        <h3 className="text-sm font-semibold">{copy.upcomingTimeOff}</h3>
        {timeOff.length === 0 ? (
          <p className="text-sm text-muted-foreground">{copy.emptyTimeOff}</p>
        ) : (
          <ul className="space-y-2">
            {timeOff.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3">
                <p className="text-sm">
                  {formatShopDateTime(row.starts_at, timezone)} – {formatShopDateTime(row.ends_at, timezone)}
                  {row.reason ? ` · ${row.reason}` : ""}
                </p>
                <Button variant="outline" className="min-h-11" onClick={() => void removeTimeOff(row.id)}>
                  {copy.delete}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
