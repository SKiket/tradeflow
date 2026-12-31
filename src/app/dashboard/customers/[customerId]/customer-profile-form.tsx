"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { bookingsCopy } from "@/lib/bookings/copy";
import { formatTagInput, parseTagInput } from "@/lib/customers/segments";
import { createClient } from "@/lib/supabase/client";

export function CustomerProfileForm({
  customerId,
  notes,
  tags,
  broadcastOptIn,
  consentLabel,
  bookingPaymentOverride,
  lang,
}: {
  customerId: string;
  notes: string;
  tags: string[];
  broadcastOptIn: boolean;
  consentLabel: string;
  bookingPaymentOverride: "" | "full" | "deposit";
  lang: "en" | "fr";
}) {
  const copy = bookingsCopy(lang);
  const router = useRouter();
  const [notesValue, setNotesValue] = useState(notes);
  const [tagsValue, setTagsValue] = useState(formatTagInput(tags));
  const [paymentOverride, setPaymentOverride] = useState(bookingPaymentOverride);
  const [optedIn, setOptedIn] = useState(broadcastOptIn);
  const [label, setLabel] = useState(consentLabel);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);

    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("customers")
      .update({
        notes: notesValue.trim() || null,
        tags: parseTagInput(tagsValue),
        booking_payment_override: paymentOverride || null,
      })
      .eq("id", customerId);

    setSaving(false);

    if (updateError) {
      setError(updateError.message);
      return;
    }

    setSaved(true);
    router.refresh();
  }

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Profile
      </h2>
      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border p-4">
        <div className="space-y-1.5">
          <Label htmlFor="customer-notes">Notes</Label>
          <textarea
            id="customer-notes"
            value={notesValue}
            onChange={(event) => setNotesValue(event.target.value)}
            rows={4}
            className="flex min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="customer-tags">Tags</Label>
          <Input
            id="customer-tags"
            value={tagsValue}
            onChange={(event) => setTagsValue(event.target.value)}
            placeholder="vip, wholesale, london"
          />
          <p className="text-xs text-muted-foreground">
            Comma-separated. Used for your own filtering — not shown to buyers.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="booking-payment">{copy.bookingPayment}</Label>
          <select
            id="booking-payment"
            className="flex min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm"
            value={paymentOverride}
            onChange={(event) =>
              setPaymentOverride(event.target.value as "" | "full" | "deposit")
            }
          >
            <option value="">{copy.useServiceSetting}</option>
            <option value="full">{copy.alwaysFull}</option>
            <option value="deposit">{copy.alwaysDeposit}</option>
          </select>
        </div>
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground" data-marketing-consent>
            {label}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={toggling}
            onClick={async () => {
              setToggling(true);
              setError(null);
              try {
                const response = await fetch(
                  `/api/dashboard/customers/${customerId}/marketing`,
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ optIn: !optedIn }),
                  },
                );
                const json = (await response.json().catch(() => ({}))) as {
                  ok?: boolean;
                  error?: string;
                  label?: string | null;
                };
                if (!response.ok || !json.ok) {
                  setError(json.error || "Could not update marketing consent.");
                  return;
                }
                setOptedIn(!optedIn);
                if (json.label) setLabel(json.label);
                router.refresh();
              } finally {
                setToggling(false);
              }
            }}
          >
            {toggling
              ? "Updating…"
              : optedIn
                ? "Opt out of marketing"
                : "Opt in to marketing"}
          </Button>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {saved ? (
          <p className="text-sm text-muted-foreground">Saved.</p>
        ) : null}
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save notes and tags"}
        </Button>
      </form>
    </section>
  );
}
