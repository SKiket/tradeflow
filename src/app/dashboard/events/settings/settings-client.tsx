"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { eventsCopy } from "@/lib/events/copy";
import { REFUND_CUTOFF_HOURS } from "@/lib/events/types";

export function EventSettingsClient({
  lang,
  cutoffHours,
}: {
  lang: "en" | "fr";
  cutoffHours: number;
}) {
  const copy = eventsCopy(lang);
  const router = useRouter();
  const [hours, setHours] = useState(String(cutoffHours));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setError(null);
    setSaved(false);
    const response = await fetch("/api/dashboard/events/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cutoffHours: Number(hours) }),
    });
    const json = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      setError(json.error || "Could not save.");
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
      {saved ? <p className="text-sm">{copy.saved}</p> : null}
      <div className="space-y-1.5">
        <Label htmlFor="refund-window">{copy.refundWindow}</Label>
        <select
          id="refund-window"
          className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
          value={hours}
          onChange={(e) => setHours(e.target.value)}
        >
          {REFUND_CUTOFF_HOURS.map((value) => (
            <option key={value} value={value}>
              {value === 0 ? copy.refundNever : copy.hoursBefore(value)}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">{copy.refundWindowHint}</p>
      </div>
      <Button type="submit" className="min-h-11">
        {copy.save}
      </Button>
    </form>
  );
}
