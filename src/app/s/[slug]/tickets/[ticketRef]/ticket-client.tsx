"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";

export function TicketClient({
  slug,
  ticketRef,
  token,
  lang,
}: {
  slug: string;
  ticketRef: string;
  token: string;
  lang: "en" | "fr";
}) {
  const copy = ticketBuyerCopy(lang);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [toLang, setToLang] = useState<"en" | "fr">(lang);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function transfer() {
    setBusy(true);
    setError(null);
    const response = await fetch(`/api/s/${encodeURIComponent(slug)}/tickets/transfer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ticketRef,
        t: token,
        name,
        phone,
        lang: toLang,
      }),
    });
    const json = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
    };
    setBusy(false);
    if (!response.ok || !json.ok) {
      setError(json.error || copy.loadError);
      return;
    }
    setDone(true);
  }

  if (done) return <p className="text-sm">{copy.transferDone}</p>;

  return (
    <div className="space-y-2 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-4">
      <p className="font-medium">{copy.transfer}</p>
      <Input
        className="min-h-11"
        placeholder={copy.newHolder}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Input
        className="min-h-11"
        placeholder={copy.phone}
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
      />
      <select
        className="min-h-11 w-full rounded-md border border-[var(--tf-border)] px-3"
        value={toLang}
        onChange={(e) => setToLang(e.target.value === "fr" ? "fr" : "en")}
      >
        <option value="en">English</option>
        <option value="fr">Français</option>
      </select>
      {error ? <p className="text-sm text-[var(--tf-status-danger-text)]">{error}</p> : null}
      <Button type="button" className="min-h-11" disabled={busy} onClick={() => void transfer()}>
        {copy.confirmTransfer}
      </Button>
    </div>
  );
}
