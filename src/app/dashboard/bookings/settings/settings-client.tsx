"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { bookingsCopy } from "@/lib/bookings/copy";
import { quotesCopy } from "@/lib/quotes/copy";
import { friendlyBookingDbError } from "@/lib/bookings/errors";
import { isValidTimeZone } from "@/lib/bookings/types";
import { createClient } from "@/lib/supabase/client";

const STEPS = [5, 10, 15, 20, 30, 60];
const CANCEL_HOURS = [0, 2, 6, 12, 24, 48, 72];

export function BookingSettingsClient({
  lang,
  businessId,
  timezone,
  minNoticeMinutes,
  maxAdvanceDays,
  slotStepMinutes,
  freeCancelHours,
  policyNote,
  quoteValidDays,
}: {
  lang: "en" | "fr";
  businessId: string;
  timezone: string;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  slotStepMinutes: number;
  freeCancelHours: number;
  policyNote: string;
  quoteValidDays: number;
}) {
  const copy = bookingsCopy(lang);
  const quoteCopy = quotesCopy(lang);
  const router = useRouter();
  const [hours, setHours] = useState(String(Math.floor(minNoticeMinutes / 60)));
  const [minutes, setMinutes] = useState(String(minNoticeMinutes % 60));
  const [days, setDays] = useState(String(maxAdvanceDays));
  const [step, setStep] = useState(String(slotStepMinutes));
  const [tz, setTz] = useState(timezone);
  const [cancelHours, setCancelHours] = useState(String(freeCancelHours));
  const [note, setNote] = useState(policyNote);
  const [quoteDays, setQuoteDays] = useState(String(quoteValidDays === 7 || quoteValidDays === 30 ? quoteValidDays : 14));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setError(null);
    setSaved(false);
    const notice = Number(hours) * 60 + Number(minutes);
    const advance = Number(days);
    const slot = Number(step);
    if (!Number.isInteger(notice) || notice < 0) {
      setError("Minimum notice cannot be negative.");
      return;
    }
    if (!Number.isInteger(advance) || advance < 1 || advance > 365) {
      setError("How far ahead customers can book must be between 1 and 365 days.");
      return;
    }
    if (!STEPS.includes(slot)) {
      setError("Slot step must be 5, 10, 15, 20, 30 or 60 minutes.");
      return;
    }
    if (!isValidTimeZone(tz.trim())) {
      setError("Enter a valid timezone, e.g. Europe/London.");
      return;
    }
    const freeHours = Number(cancelHours);
    if (!CANCEL_HOURS.includes(freeHours)) {
      setError("Choose a free cancellation window.");
      return;
    }
    if (note.trim().length > 300) {
      setError("Policy note can be at most 300 characters.");
      return;
    }
    const validity = Number(quoteDays);
    if (validity !== 7 && validity !== 14 && validity !== 30) {
      setError("Quote validity must be 7, 14 or 30 days.");
      return;
    }
    const { error: updateError } = await createClient()
      .from("businesses")
      .update({
        booking_min_notice_minutes: notice,
        booking_max_advance_days: advance,
        booking_slot_step_minutes: slot,
        timezone: tz.trim(),
        booking_free_cancel_hours: freeHours,
        booking_policy_note: note.trim() || null,
        quote_valid_days: validity,
      })
      .eq("id", businessId);
    if (updateError) {
      setError(friendlyBookingDbError(updateError.message));
      return;
    }
    setSaved(true);
    router.refresh();
  }

  return (
    <form
      className="max-w-lg space-y-4 rounded-xl border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {saved ? <p className="text-sm">{copy.settingsSaved}</p> : null}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="notice-hours">{copy.minNotice} ({copy.hoursLabel})</Label>
          <Input id="notice-hours" className="min-h-11" value={hours} onChange={(e) => setHours(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="notice-minutes">{copy.minutesLabel}</Label>
          <Input id="notice-minutes" className="min-h-11" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="max-advance">{copy.maxAdvance} ({copy.daysLabel})</Label>
        <Input id="max-advance" className="min-h-11" value={days} onChange={(e) => setDays(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="slot-step">{copy.slotStep}</Label>
        <select
          id="slot-step"
          className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
          value={step}
          onChange={(e) => setStep(e.target.value)}
        >
          {STEPS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="timezone">{copy.timezone}</Label>
        <Input id="timezone" className="min-h-11" value={tz} onChange={(e) => setTz(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="free-cancel">{copy.freeCancelWindow}</Label>
        <select
          id="free-cancel"
          className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
          value={cancelHours}
          onChange={(e) => setCancelHours(e.target.value)}
        >
          {CANCEL_HOURS.map((value) => (
            <option key={value} value={value}>
              {value === 0 ? copy.freeCancelNone : `${value}h`}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="policy-note">{copy.policyNote}</Label>
        <textarea
          id="policy-note"
          maxLength={300}
          className="flex min-h-20 w-full rounded-lg border px-3 py-2 text-sm"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{copy.policyNoteHint}</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="quote-validity">{quoteCopy.quoteValidity}</Label>
        <select
          id="quote-validity"
          className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
          value={quoteDays}
          onChange={(e) => setQuoteDays(e.target.value)}
        >
          {[7, 14, 30].map((value) => (
            <option key={value} value={value}>
              {quoteCopy.days(value)}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" className="min-h-11">
        {copy.save}
      </Button>
    </form>
  );
}
