"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { eventsCopy } from "@/lib/events/copy";

export function DoorLinkPanel({
  lang,
  eventId,
  initialVersion,
  initialUrl,
}: {
  lang: "en" | "fr";
  eventId: string;
  initialVersion: number;
  initialUrl: string | null;
}) {
  const copy = eventsCopy(lang);
  const [version, setVersion] = useState(initialVersion);
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(action: "on" | "rotate" | "off") {
    setBusy(true);
    setError(null);
    setCopied(false);
    const response = await fetch(`/api/dashboard/events/${eventId}/door-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const json = (await response.json().catch(() => ({}))) as {
      doorLinkVersion?: number;
      url?: string | null;
      error?: string;
    };
    setBusy(false);
    if (!response.ok) {
      setError(json.error || copy.notValid);
      return;
    }
    setVersion(json.doorLinkVersion ?? 0);
    setUrl(json.url ?? null);
  }

  async function copyUrl() {
    if (!url) return;
    await navigator.clipboard.writeText(url);
    setCopied(true);
  }

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h3 className="text-sm font-medium">{copy.doorLink}</h3>
      <p className="text-sm text-muted-foreground">{copy.doorLinkWarning}</p>
      {version >= 1 && url ? (
        <>
          <p className="break-all font-sans text-sm tabular-nums">{url}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void copyUrl()}>
              {copied ? copy.doorLinkCopied : copy.doorLinkCopy}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void act("rotate")}>
              {copy.doorLinkNew}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void act("off")}>
              {copy.doorLinkOff}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{copy.doorLinkOffHint}</p>
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => void act("on")}>
            {copy.doorLinkOn}
          </Button>
        </>
      )}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
