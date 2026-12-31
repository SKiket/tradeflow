"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { eventsCopy } from "@/lib/events/copy";
import { ticketRefParam } from "@/lib/events/format";
import { createClient } from "@/lib/supabase/client";

type CheckInResult = {
  result: string;
  holder_name: string | null;
  ticket_type_name: string | null;
};

export function CheckInClient({
  lang,
  businessId,
  userId,
}: {
  lang: "en" | "fr";
  businessId: string;
  userId: string;
}) {
  const copy = eventsCopy(lang);
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CheckInResult | null>(null);

  async function submit() {
    const parsed = ticketRefParam(ref);
    setBusy(true);
    const { data, error } = await createClient().rpc("check_in_ticket", {
      p_business_id: businessId,
      p_ref: parsed || ref.trim().toUpperCase(),
      p_user: userId,
    });
    setBusy(false);
    if (error) {
      setOutcome({ result: "not_valid", holder_name: null, ticket_type_name: null });
      return;
    }
    const row = (Array.isArray(data) ? data[0] : data) as CheckInResult | undefined;
    setOutcome(
      row ?? { result: "not_found", holder_name: null, ticket_type_name: null },
    );
  }

  const tone =
    outcome?.result === "ok"
      ? "ok"
      : outcome?.result === "already_checked_in"
        ? "already"
        : outcome
          ? "bad"
          : null;

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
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
      {outcome && tone ? (
        <p
          data-checkin-result={tone}
          className={
            tone === "ok"
              ? "rounded-xl bg-tradeflow-status-success px-4 py-3 text-sm text-tradeflow-status-success-text"
              : tone === "already"
                ? "rounded-xl bg-tradeflow-status-warning px-4 py-3 text-sm text-tradeflow-status-warning-text"
                : "rounded-xl bg-tradeflow-status-danger px-4 py-3 text-sm text-tradeflow-status-danger-text"
          }
        >
          {tone === "ok"
            ? copy.welcome(outcome.holder_name || "guest", outcome.ticket_type_name || "")
            : tone === "already"
              ? copy.alreadyCheckedIn
              : copy.notValid}
        </p>
      ) : null}
    </form>
  );
}
