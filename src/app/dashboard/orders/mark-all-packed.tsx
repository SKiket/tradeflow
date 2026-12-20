"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { packCopy, type PackLang } from "@/lib/orders/pack-copy";

export function MarkAllPacked({
  orderIds,
  lang,
}: {
  orderIds: string[];
  lang: PackLang;
}) {
  const copy = packCopy(lang);
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = orderIds.length;

  async function packAll() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/orders/pack-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds }),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        skipped?: number;
        skippedOrders?: Array<{ reason?: string }>;
      };
      if (!response.ok || json.ok === false) {
        throw new Error(json.error?.trim() || `Request failed (${response.status})`);
      }
      if ((json.skipped ?? 0) > 0) {
        const reasons = (json.skippedOrders ?? [])
          .map((row) => row.reason)
          .filter(Boolean)
          .join(" ");
        setError(reasons || "Some orders could not be packed.");
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (count === 0) return null;

  return (
    <div className="space-y-2 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4">
      {confirming ? (
        <>
          <p className="text-sm text-[var(--tf-text-primary)]">
            {copy.markAllConfirm(count)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => void packAll()}>
              {copy.markAll}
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
          {copy.markAll}
        </Button>
      )}
      {error ? (
        <p className="text-sm text-tradeflow-status-danger-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
