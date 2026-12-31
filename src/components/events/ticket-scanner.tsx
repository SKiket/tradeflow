"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { eventsCopy } from "@/lib/events/copy";

export function TicketScanner({
  lang,
  onScan,
}: {
  lang: "en" | "fr";
  onScan: (payload: string) => void;
}) {
  const copy = eventsCopy(lang);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef<{ stop: () => void; destroy: () => void } | null>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function start() {
      setError(null);
      if (typeof window !== "undefined" && !window.isSecureContext) {
        setError(copy.cameraInsecure);
        return;
      }
      try {
        const QrScanner = (await import("qr-scanner")).default;
        if (cancelled || !videoRef.current) return;
        const hasCamera = await QrScanner.hasCamera();
        if (!hasCamera) {
          setError(copy.cameraMissing);
          return;
        }
        const scanner = new QrScanner(
          videoRef.current,
          (result) => {
            const payload = result.data?.trim() ?? "";
            if (!payload) return;
            const now = Date.now();
            if (payload === lastRef.current.code && now - lastRef.current.at < 3000) {
              return;
            }
            lastRef.current = { code: payload, at: now };
            onScanRef.current(payload);
          },
          {
            preferredCamera: "environment",
            highlightScanRegion: true,
            returnDetailedScanResult: true,
          },
        );
        scannerRef.current = scanner;
        await scanner.start();
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          setError(copy.cameraDenied);
        } else if (name === "NotFoundError" || name === "OverconstrainedError") {
          setError(copy.cameraMissing);
        } else {
          setError(copy.cameraMissing);
        }
      }
    }

    void start();
    return () => {
      cancelled = true;
      scannerRef.current?.stop();
      scannerRef.current?.destroy();
      scannerRef.current = null;
    };
  }, [open, copy.cameraDenied, copy.cameraInsecure, copy.cameraMissing]);

  return (
    <div className="space-y-2">
      {open ? (
        <>
          <video
            ref={videoRef}
            className="aspect-square w-full rounded-xl bg-[var(--copalla-navy-deep)] object-cover"
            muted
            playsInline
          />
          <Button
            type="button"
            variant="outline"
            className="min-h-12 w-full"
            onClick={() => setOpen(false)}
          >
            {copy.stopCamera}
          </Button>
        </>
      ) : (
        <Button
          type="button"
          variant="outline"
          className="min-h-12 w-full"
          onClick={() => setOpen(true)}
        >
          {copy.scanTicket}
        </Button>
      )}
      {error ? <p className="text-sm text-[var(--tf-status-danger-text)]">{error}</p> : null}
    </div>
  );
}
