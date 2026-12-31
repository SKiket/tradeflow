"use client";

import { useState } from "react";

import { CheckInResultCard } from "@/components/events/check-in-result";
import { TicketScanner } from "@/components/events/ticket-scanner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { eventsCopy } from "@/lib/events/copy";

type CheckInResult = {
  result: string;
  holder_name: string | null;
  ticket_type_name: string | null;
};

export function CheckInClient({
  lang,
  eventId,
}: {
  lang: "en" | "fr";
  eventId: string;
}) {
  const copy = eventsCopy(lang);
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CheckInResult | null>(null);

  async function submit(payload: string) {
    if (busy) return;
    setBusy(true);
    const response = await fetch(`/api/dashboard/events/${eventId}/check-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: payload }),
    });
    const json = (await response.json().catch(() => ({}))) as CheckInResult;
    setBusy(false);
    setOutcome({
      result: json.result || "not_valid",
      holder_name: json.holder_name ?? null,
      ticket_type_name: json.ticket_type_name ?? null,
    });
  }

  return (
    <div className="space-y-4">
      <TicketScanner lang={lang} onScan={(payload) => void submit(payload)} />
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(ref);
        }}
      >
        <p className="text-sm text-muted-foreground">{copy.checkInHint}</p>
        <div className="space-y-1.5">
          <Label htmlFor="ticket-ref">{copy.ref}</Label>
          <Input
            id="ticket-ref"
            className="min-h-14 text-lg uppercase"
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
          />
        </div>
        <Button type="submit" className="min-h-12 w-full" disabled={busy}>
          {copy.checkInSubmit}
        </Button>
      </form>
      {outcome ? (
        <CheckInResultCard
          lang={lang}
          result={outcome.result}
          holderName={outcome.holder_name}
          typeName={outcome.ticket_type_name}
        />
      ) : null}
    </div>
  );
}
