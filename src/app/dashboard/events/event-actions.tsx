"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { eventsCopy } from "@/lib/events/copy";

export function EventActions({
  lang,
  eventId,
  status,
  hasSales,
}: {
  lang: "en" | "fr";
  eventId: string;
  status: string;
  hasSales: boolean;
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
      <Button type="button" variant="outline" className="min-h-11" disabled>
        {copy.cancel}
      </Button>
      <p className="w-full text-sm text-muted-foreground">{copy.cancelDisabled}</p>
    </div>
  );
}
