"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { labelCopy, type LabelLang } from "@/lib/orders/label-copy";

type BuyAllRow = {
  orderId: string;
  ok: boolean;
  message?: string;
  reason?: string;
  retry?: boolean;
  manualDispatch?: boolean;
  skipped?: boolean;
};

export function BuyAllLabels({
  orderIds,
  lang,
}: {
  orderIds: string[];
  lang: LabelLang;
}) {
  const copy = labelCopy(lang);
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    bought: number;
    attention: BuyAllRow[];
    boughtOrderIds: string[];
  } | null>(null);
  const count = orderIds.length;

  async function buyAll(ids = orderIds) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/orders/labels/buy-all", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept-Language": lang,
        },
        body: JSON.stringify({ orderIds: ids }),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        results?: BuyAllRow[];
        totals?: { bought?: number };
        boughtOrderIds?: string[];
      };
      if (!response.ok || json.ok === false) {
        throw new Error(json.error?.trim() || copy.genericFail);
      }
      const attention = (json.results ?? []).filter(
        (row) => !row.ok && !row.skipped,
      );
      setSummary({
        bought: json.totals?.bought ?? 0,
        attention,
        boughtOrderIds: json.boughtOrderIds ?? [],
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.genericFail);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (count === 0 && !summary) return null;

  return (
    <div
      className="space-y-2 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4"
      data-tf-buy-all-labels
    >
      {count > 0 ? (
        confirming ? (
          <>
            <p className="text-sm text-[var(--tf-text-primary)]">
              {copy.buyConfirmCovered}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={busy} onClick={() => void buyAll()}>
                {copy.buyLabelsFor(count)}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                {copy.cancel}
              </Button>
            </div>
          </>
        ) : (
          <Button type="button" onClick={() => setConfirming(true)}>
            {copy.buyLabelsFor(count)}
          </Button>
        )
      ) : null}
      {summary ? (
        <div className="space-y-2" data-tf-buy-all-summary>
          <p className="text-sm text-[var(--tf-text-primary)]">
            {copy.boughtCount(summary.bought)}
            {summary.attention.length
              ? ` · ${copy.attentionCount(summary.attention.length)}`
              : ""}
          </p>
          {summary.attention.map((row) => (
            <p key={row.orderId} className="text-sm text-[var(--tf-text-secondary)]">
              {row.message ?? row.reason}{" "}
              {row.manualDispatch ? (
                <Link
                  href={`/dashboard/orders/${row.orderId}`}
                  className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
                >
                  {copy.chooseCourier}
                </Link>
              ) : null}
              {row.retry ? (
                <button
                  type="button"
                  className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
                  onClick={() =>
                    void buyAll(summary.attention.map((item) => item.orderId))
                  }
                >
                  {copy.retry}
                </button>
              ) : null}
            </p>
          ))}
          {summary.boughtOrderIds.length ? (
            <a
              href={`/api/orders/labels/print?orderIds=${encodeURIComponent(summary.boughtOrderIds.join(","))}`}
              className="inline-flex h-9 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium text-[var(--copalla-navy)]"
            >
              {copy.printAll}
            </a>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="text-sm text-tradeflow-status-danger-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
