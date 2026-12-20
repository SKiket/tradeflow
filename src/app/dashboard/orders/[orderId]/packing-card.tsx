"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SIZE_CLASSES, type SizeClass } from "@/lib/orders/delivery-rates";
import { labelCopy } from "@/lib/orders/label-copy";
import {
  packCopy,
  type PackLang,
} from "@/lib/orders/pack-copy";
import {
  packingExceedsQuote,
  type PackedParcelRecord,
} from "@/lib/orders/pack-order";

type DraftParcel = {
  size: SizeClass;
  weightGrams: string;
};

function toDraft(parcels: PackedParcelRecord[]): DraftParcel[] {
  if (!parcels.length) return [{ size: "small", weightGrams: "" }];
  return parcels.map((parcel) => ({
    size: parcel.size,
    weightGrams: String(parcel.weightGrams),
  }));
}

function parseDraft(
  drafts: DraftParcel[],
): { ok: true; parcels: PackedParcelRecord[] } | { ok: false } {
  if (drafts.length < 1 || drafts.length > 10) return { ok: false };
  const parcels: PackedParcelRecord[] = [];
  for (const draft of drafts) {
    const weight = Number.parseInt(draft.weightGrams, 10);
    if (
      !Number.isInteger(weight) ||
      weight < 1 ||
      weight > 30000 ||
      String(weight) !== draft.weightGrams.trim()
    ) {
      return { ok: false };
    }
    parcels.push({ size: draft.size, weightGrams: weight });
  }
  return { ok: true, parcels };
}

function kgLabel(grams: string, lang: PackLang): string {
  const value = Number.parseInt(grams, 10);
  if (!Number.isFinite(value) || value <= 0) return "";
  const kg = value / 1000;
  const text =
    lang === "fr"
      ? kg.toFixed(1).replace(".", ",")
      : Number.isInteger(kg)
        ? String(kg)
        : kg.toFixed(1);
  return packCopy(lang).weightKg(text);
}

async function postJson(path: string, body?: Record<string, unknown>) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const json = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
  };
  if (!response.ok || json.ok === false) {
    throw new Error(json.error?.trim() || `Request failed (${response.status})`);
  }
}

export function PackingCard({
  orderId,
  lang,
  quotedParcels,
  packedAt,
  packedParcels,
  packedOnLabel,
}: {
  orderId: string;
  lang: PackLang;
  quotedParcels: PackedParcelRecord[];
  packedAt: string | null;
  packedParcels: PackedParcelRecord[] | null;
  packedOnLabel: string | null;
}) {
  const copy = packCopy(lang);
  const labels = labelCopy(lang);
  const router = useRouter();
  const packed = Boolean(packedAt);
  const [drafts, setDrafts] = useState<DraftParcel[]>(() =>
    toDraft(packedParcels?.length ? packedParcels : quotedParcels),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [manualDispatch, setManualDispatch] = useState(false);

  const parsed = useMemo(() => parseDraft(drafts), [drafts]);
  const exceeds =
    parsed.ok && packingExceedsQuote(quotedParcels, parsed.parcels);

  async function markPacked() {
    if (!parsed.ok) {
      setError("Parcel weight must be a whole number of grams from 1 to 30000.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/orders/${orderId}/pack`, { parcels: parsed.parcels });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function buyLabels() {
    setBusy(true);
    setError(null);
    setRetry(false);
    setManualDispatch(false);
    try {
      const response = await fetch(`/api/orders/${orderId}/labels`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept-Language": lang,
        },
        body: JSON.stringify({}),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        reason?: string;
        retry?: boolean;
        manualDispatch?: boolean;
      };
      if (!response.ok || json.ok === false) {
        setRetry(Boolean(json.retry));
        setManualDispatch(Boolean(json.manualDispatch));
        throw new Error(json.message?.trim() || json.reason?.trim() || labels.genericFail);
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : labels.genericFail);
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/orders/${orderId}/unpack`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="space-y-3 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4"
      data-tf-packing-card
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
        {copy.packing}
      </h2>

      {packed ? (
        <div className="space-y-3">
          <p className="text-sm text-[var(--tf-text-primary)]">
            {packedOnLabel ?? copy.packedOn("")}
          </p>
          {(packedParcels ?? quotedParcels).map((parcel, index) => (
            <p
              key={`${parcel.size}-${index}`}
              className="text-sm text-[var(--tf-text-secondary)]"
            >
              {copy.parcel} {index + 1}: {copy[parcel.size]} ·{" "}
              <span className="tabular-nums">{parcel.weightGrams} g</span>
            </p>
          ))}
          {packingExceedsQuote(quotedParcels, packedParcels ?? quotedParcels) ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">
              {copy.biggerNote}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy}
              onClick={() => void buyLabels()}
            >
              {labels.buyLabels}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void undo()}
            >
              {copy.undo}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {drafts.map((draft, index) => (
            <div
              key={index}
              className="space-y-2 rounded-lg border border-[var(--tf-border)] p-3"
            >
              <p className="text-sm font-medium text-[var(--tf-text-primary)]">
                {copy.parcel} {index + 1}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium">{copy.size}</span>
                  <select
                    value={draft.size}
                    onChange={(event) => {
                      const size = event.target.value as SizeClass;
                      setDrafts((current) =>
                        current.map((row, i) =>
                          i === index ? { ...row, size } : row,
                        ),
                      );
                    }}
                    className="flex h-9 w-full rounded-lg border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-1 text-sm text-[var(--tf-text-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
                  >
                    {SIZE_CLASSES.map((size) => (
                      <option key={size} value={size}>
                        {copy[size]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`pack-weight-${index}`}>{copy.weightGrams}</Label>
                  <Input
                    id={`pack-weight-${index}`}
                    inputMode="numeric"
                    value={draft.weightGrams}
                    onChange={(event) => {
                      const weightGrams = event.target.value;
                      setDrafts((current) =>
                        current.map((row, i) =>
                          i === index ? { ...row, weightGrams } : row,
                        ),
                      );
                    }}
                  />
                  {kgLabel(draft.weightGrams, lang) ? (
                    <p className="text-xs tabular-nums text-[var(--tf-text-muted)]">
                      {kgLabel(draft.weightGrams, lang)}
                    </p>
                  ) : null}
                </div>
              </div>
              {drafts.length > 1 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setDrafts((current) => current.filter((_, i) => i !== index))
                  }
                >
                  {copy.removeParcel}
                </Button>
              ) : null}
            </div>
          ))}
          {drafts.length < 10 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setDrafts((current) => [
                  ...current,
                  { size: "small", weightGrams: "" },
                ])
              }
            >
              {copy.addParcel}
            </Button>
          ) : null}
          {exceeds ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">{copy.biggerNote}</p>
          ) : null}
          <Button
            type="button"
            disabled={busy}
            onClick={() => void markPacked()}
          >
            {copy.markPacked}
          </Button>
        </div>
      )}

      {error ? (
        <p className="text-sm text-tradeflow-status-danger-text" role="alert">
          {error}{" "}
          {retry ? (
            <button
              type="button"
              className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
              onClick={() => void buyLabels()}
            >
              {labels.retry}
            </button>
          ) : null}
          {manualDispatch ? (
            <a
              href="#dispatch"
              className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
            >
              {labels.chooseCourier}
            </a>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
