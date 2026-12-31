"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { eventsCopy } from "@/lib/events/copy";
import { formatGbpPence } from "@/lib/money/gbp";

export function EventActions({
  lang,
  eventId,
  status,
  hasSales,
  ticketCount,
  refundPence,
  failedRefunds,
}: {
  lang: "en" | "fr";
  eventId: string;
  status: string;
  hasSales: boolean;
  ticketCount: number;
  refundPence: number;
  failedRefunds: number;
}) {
  const copy = eventsCopy(lang);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(path: string) {
    setBusy(true);
    setError(null);
    const response = await fetch(path, { method: "POST" });
    const json = (await response.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setError(json.error || "Could not update the event.");
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-wrap gap-2">
      {error ? <p className="w-full text-sm text-destructive">{error}</p> : null}
      {status === "draft" ? (
        <Button
          type="button"
          className="min-h-11"
          disabled={busy}
          onClick={() => void post(`/api/dashboard/events/${eventId}/publish`)}
        >
          {copy.publish}
        </Button>
      ) : null}
      {status === "published" && !hasSales ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={busy}
          onClick={() => void post(`/api/dashboard/events/${eventId}/unpublish`)}
        >
          {copy.unpublish}
        </Button>
      ) : null}
      {status !== "cancelled" ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={busy}
          onClick={() => {
            const total =
              refundPence <= 0 ? copy.free : formatGbpPence(refundPence, lang);
            if (!window.confirm(copy.cancelConfirm(ticketCount, total))) return;
            void post(`/api/dashboard/events/${eventId}/cancel`);
          }}
        >
          {copy.cancel}
        </Button>
      ) : null}
      {failedRefunds > 0 ? (
        <>
          <p className="w-full text-sm text-destructive">{copy.refundFailed(failedRefunds)}</p>
          <Button
            type="button"
            className="min-h-11"
            disabled={busy}
            onClick={() => void post(`/api/dashboard/events/${eventId}/retry-refunds`)}
          >
            {copy.retryRefunds}
          </Button>
        </>
      ) : null}
    </div>
  );
}
