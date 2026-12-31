"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import type { PublicTicketType } from "@/lib/events/public-events";
import { formatGbpPence } from "@/lib/money/gbp";

export function BuyForm({
  slug,
  eventId,
  lang,
  types,
}: {
  slug: string;
  eventId: string;
  lang: "en" | "fr";
  types: PublicTicketType[];
}) {
  const copy = ticketBuyerCopy(lang);
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, number>>({});
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [language, setLanguage] = useState<"en" | "fr">(lang);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const total = useMemo(() => {
    return types.reduce((sum, type) => sum + type.pricePence * (qty[type.id] ?? 0), 0);
  }, [qty, types]);

  function setCount(type: PublicTicketType, next: number) {
    const cap = Math.min(type.maxPerOrder, type.remaining);
    setQty((current) => ({
      ...current,
      [type.id]: Math.max(0, Math.min(cap, next)),
    }));
  }

  async function submit() {
    setBusy(true);
    setError(null);
    const items = types
      .map((type) => ({ ticketTypeId: type.id, quantity: qty[type.id] ?? 0 }))
      .filter((item) => item.quantity > 0);
    const response = await fetch(`/api/s/${encodeURIComponent(slug)}/events/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventId,
        items,
        name,
        phone,
        email,
        lang: language,
      }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      checkoutUrl?: string | null;
      managePath?: string;
    };
    setBusy(false);
    if (!response.ok || !body.ok) {
      setError(body.error || copy.loadError);
      return;
    }
    if (body.checkoutUrl) {
      window.location.href = body.checkoutUrl;
      return;
    }
    if (body.managePath) router.push(body.managePath);
  }

  return (
    <div className="space-y-4">
      {types.map((type) => {
        const count = qty[type.id] ?? 0;
        const soldOut = type.remaining <= 0;
        return (
          <div
            key={type.id}
            className="rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">{type.name}</p>
                <p className="font-sans text-sm tabular-nums text-[var(--tf-text-secondary)]">
                  {type.pricePence <= 0 ? copy.free : formatGbpPence(type.pricePence, lang)}
                  {" · "}
                  {soldOut ? copy.soldOut : copy.remaining(type.remaining)}
                </p>
              </div>
              {soldOut ? (
                <p className="text-sm font-medium">{copy.soldOut}</p>
              ) : (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 min-w-11"
                    onClick={() => setCount(type, count - 1)}
                  >
                    −
                  </Button>
                  <span className="font-sans min-w-6 text-center tabular-nums">{count}</span>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 min-w-11"
                    onClick={() => setCount(type, count + 1)}
                  >
                    +
                  </Button>
                </div>
              )}
            </div>
          </div>
        );
      })}
      <p className="font-sans text-base font-semibold tabular-nums">
        {copy.total}: {total <= 0 ? copy.free : formatGbpPence(total, lang)}
      </p>
      <label className="block text-sm">
        {copy.name}
        <Input className="mt-1 min-h-11" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block text-sm">
        {copy.phone}
        <Input className="mt-1 min-h-11" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </label>
      <label className="block text-sm">
        {copy.email}
        <Input className="mt-1 min-h-11" value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <label className="block text-sm">
        {copy.language}
        <select
          className="mt-1 min-h-11 w-full rounded-md border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3"
          value={language}
          onChange={(e) => setLanguage(e.target.value === "fr" ? "fr" : "en")}
        >
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
      </label>
      {error ? <p className="text-sm text-[var(--tf-status-danger-text)]">{error}</p> : null}
      <Button
        type="button"
        className="min-h-11 w-full"
        disabled={busy || total < 0 || types.every((type) => (qty[type.id] ?? 0) === 0)}
        onClick={() => void submit()}
      >
        {total > 0 ? copy.pay : copy.buy}
      </Button>
    </div>
  );
}
