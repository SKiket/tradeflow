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
  checkedIn?: number;
  total?: number;
};

export function DoorClient({
  lang,
  eventId,
  token,
  initialCheckedIn,
  initialTotal,
}: {
  lang: "en" | "fr";
  eventId: string;
  token: string;
  initialCheckedIn: number;
  initialTotal: number;
}) {
  const copy = eventsCopy(lang);
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkedIn, setCheckedIn] = useState(initialCheckedIn);
  const [total, setTotal] = useState(initialTotal);
  const [outcome, setOutcome] = useState<CheckInResult | null>(null);

  async function submit(payload: string) {
    if (busy) return;
    setBusy(true);
    const response = await fetch(`/api/door/${eventId}/check-in`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: payload, t: token }),
    });
    const json = (await response.json().catch(() => ({}))) as CheckInResult;
    setBusy(false);
    setOutcome({
      result: json.result || "not_valid",
      holder_name: json.holder_name ?? null,
      ticket_type_name: json.ticket_type_name ?? null,
    });
    if (typeof json.checkedIn === "number") setCheckedIn(json.checkedIn);
    if (typeof json.total === "number") setTotal(json.total);
  }

  return (
    <div className="space-y-4">
      <p data-door-count className="font-sans text-lg tabular-nums">
        {copy.doorCount(checkedIn, total)}
      </p>
      <TicketScanner lang={lang} onScan={(payload) => void submit(payload)} />
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(ref);
        }}
      >
        <p className="text-sm text-[var(--tf-text-secondary)]">{copy.checkInHint}</p>
        <div className="space-y-1.5">
          <Label htmlFor="door-ticket-ref">{copy.ref}</Label>
          <Input
            id="door-ticket-ref"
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
