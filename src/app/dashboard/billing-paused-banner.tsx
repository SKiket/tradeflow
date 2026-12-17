"use client";

import { useState } from "react";
import Link from "next/link";

const CTA =
  "inline-flex h-9 items-center rounded-full bg-[var(--copalla-amber)] px-4 text-sm font-medium text-[var(--copalla-navy)] hover:bg-[var(--copalla-orange)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)] focus-visible:ring-offset-2 disabled:opacity-60";

export function BillingPausedBanner({
  title,
  body,
  hasCustomer,
}: {
  title: string;
  body: string;
  hasCustomer: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function openPortal() {
    setError(null);
    setPending(true);
    try {
      const response = await fetch("/api/dashboard/billing-portal", {
        method: "POST",
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        throw new Error(result.error ?? "Could not open billing.");
      }
      window.location.href = result.url;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setPending(false);
    }
  }

  return (
    <div
      role="alert"
      className="border-b border-[var(--tf-border)] border-l-4 border-l-[var(--tf-status-danger)] bg-tradeflow-status-danger px-4 py-3 text-tradeflow-status-danger-text md:px-6"
    >
      <p className="text-sm font-semibold">{title}</p>
      <p className="mt-1 text-sm text-[var(--tf-text-primary)]">{body}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {hasCustomer ? (
          <button
            type="button"
            onClick={() => void openPortal()}
            disabled={pending}
            className={CTA}
          >
            {pending ? "Opening…" : "Manage billing"}
          </button>
        ) : (
          <Link href="/dashboard/settings#billing" className={CTA}>
            Manage billing
          </Link>
        )}
        <Link
          href="/dashboard/settings#billing"
          className="text-sm font-medium text-[var(--copalla-navy)] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
        >
          Billing settings
        </Link>
      </div>
      {error ? (
        <p className="mt-2 text-sm text-tradeflow-status-danger-text">{error}</p>
      ) : null}
    </div>
  );
}
