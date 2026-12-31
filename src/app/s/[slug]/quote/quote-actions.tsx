"use client";

import { useState } from "react";

import { quoteBuyerCopy } from "@/lib/quotes/buyer-copy";

export function QuoteActions({
  slug,
  quoteRef,
  token,
  lang,
}: {
  slug: string;
  quoteRef: string;
  token: string;
  lang: "en" | "fr";
}) {
  const copy = quoteBuyerCopy(lang);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(path: "accept" | "decline") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/s/${encodeURIComponent(slug)}/quote/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref: quoteRef, t: token }),
      });
      const body = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error || copy.working);
      window.location.reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.working);
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 space-y-3">
      {error ? (
        <p className="rounded-[12px] border border-tradeflow-status-danger-border bg-tradeflow-status-danger px-3 py-2 text-sm text-tradeflow-status-danger-text">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void post("accept")}
        className="tf-checkout-pay flex min-h-11 w-full items-center justify-center rounded-full px-3 text-sm font-semibold disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        {busy ? copy.working : copy.accept}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          if (window.confirm(copy.declineConfirm)) void post("decline");
        }}
        className="flex min-h-11 w-full items-center justify-center rounded-full border border-[var(--copalla-navy)] px-3 text-sm font-semibold text-[var(--copalla-navy)] disabled:opacity-50"
      >
        {copy.decline}
      </button>
    </div>
  );
}
