"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/lib/i18n";
import {
  PARCEL_MAX_GRAMS,
  SIZE_CLASSES,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import { formatPence } from "@/lib/orders/display";
import {
  containsRawShippoLeak,
  formatLabelPence,
  labelCopy,
} from "@/lib/orders/label-copy";
import {
  packCopy,
  planLimitMessage,
  type PackLang,
} from "@/lib/orders/pack-copy";
import {
  checkParcelsAgainstPlan,
  packingExceedsQuote,
  sizesFromPlan,
  type PackedParcelRecord,
} from "@/lib/orders/pack-order";
import type { ParcelRates } from "@/lib/orders/parcel-rates";

type Quote = {
  key: string;
  parcels: ParcelRates[];
  error: string | null;
};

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
      weight > PARCEL_MAX_GRAMS[draft.size] ||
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
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteRun, setQuoteRun] = useState(0);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [biggerOpen, setBiggerOpen] = useState(false);
  const [extraAgreed, setExtraAgreed] = useState(false);
  const hasPlan = quotedParcels.length > 0;

  const quoteKey = packedAt
    ? `${orderId}:${packedAt}:${JSON.stringify(packedParcels ?? [])}:${quoteRun}`
    : null;
  const current = quote && quote.key === quoteKey ? quote : null;
  const quoting = Boolean(quoteKey) && !current;
  const toBuy = (current?.parcels ?? []).filter((parcel) => !parcel.alreadyBought);
  const extraTotal = toBuy.reduce((sum, parcel) => {
    const rate = parcel.rates.find(
      (row) => row.objectId === choices[parcel.parcelIndex],
    );
    return sum + (rate?.extraPence ?? 0);
  }, 0);
  const canBuy =
    Boolean(current && !current.error) &&
    toBuy.every((parcel) => Boolean(choices[parcel.parcelIndex])) &&
    (extraTotal <= 0 || extraAgreed);

  useEffect(() => {
    if (!quoteKey) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/orders/${orderId}/parcel-rates`, {
          method: "POST",
        });
        const json = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          parcels?: ParcelRates[];
        };
        if (!response.ok || !json.ok || !json.parcels) {
          throw new Error(json.error?.trim() || "");
        }
        if (cancelled) return;
        const picks: Record<number, string> = {};
        for (const parcel of json.parcels) {
          const auto = parcel.rates.find((rate) => rate.autoPick);
          if (auto) picks[parcel.parcelIndex] = auto.objectId;
        }
        setChoices(picks);
        setExtraAgreed(false);
        setQuote({ key: quoteKey, parcels: json.parcels, error: null });
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "";
        const parcel = (packedParcels?.length ? packedParcels : quotedParcels)[0];
        const plain = parcel
          ? t("parcel.no_courier_quote", lang, {
              size: packCopy(lang)[parcel.size],
              weight: parcel.weightGrams,
            })
          : labelCopy(lang).quoteFailed;
        setQuote({
          key: quoteKey,
          parcels: [],
          error:
            detail && !containsRawShippoLeak(detail) ? detail : plain,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orderId, quoteKey, lang]);

  function requote() {
    setQuoteRun((run) => run + 1);
  }

  const parsed = useMemo(() => parseDraft(drafts), [drafts]);
  const exceeds =
    parsed.ok && packingExceedsQuote(quotedParcels, parsed.parcels);

  async function markPacked(asPlanned = false) {
    if (!asPlanned && !parsed.ok) {
      setError(
        `Parcel weight must be a whole number of grams from 1 to ${Math.max(
          ...drafts.map((draft) => PARCEL_MAX_GRAMS[draft.size]),
        )}.`,
      );
      return;
    }
    const parcels = !asPlanned && parsed.ok ? parsed.parcels : undefined;
    const limit = parcels && hasPlan ? checkParcelsAgainstPlan(quotedParcels, parcels) : null;
    if (limit) {
      setError(planLimitMessage(limit, lang));
      return;
    }
    setBusy(true);
    setError(null);
    setRetry(false);
    setManualDispatch(false);
    try {
      await postJson(`/api/orders/${orderId}/pack`, parcels ? { parcels } : {});
      setBiggerOpen(false);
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
        body: JSON.stringify(
          toBuy.length
            ? {
                rateChoices: toBuy.map((parcel) => ({
                  parcelIndex: parcel.parcelIndex,
                  rateObjectId: choices[parcel.parcelIndex],
                })),
                confirmExtraPence: extraTotal,
              }
            : {},
        ),
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        bought?: number;
        message?: string;
        reason?: string;
        retry?: boolean;
        manualDispatch?: boolean;
      };
      if (!response.ok || json.ok === false) {
        setRetry(Boolean(json.retry));
        setManualDispatch(Boolean(json.manualDispatch));
        if (json.bought || json.message === labels.choiceInvalid) {
          setRetry(false);
          requote();
        }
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
    setRetry(false);
    setManualDispatch(false);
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
      id="packing"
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
          <div className="space-y-3" data-tf-parcel-rates>
            <p className="text-sm font-medium text-[var(--tf-text-primary)]">
              {labels.courierOptions}
            </p>
            {quoting ? (
              <p className="text-sm text-[var(--tf-text-secondary)]" role="status">
                {labels.quoting}
              </p>
            ) : current?.error ? (
              <div className="space-y-2">
                <p className="text-sm text-tradeflow-status-danger-text" role="alert">
                  {current.error}
                </p>
                <Button type="button" variant="outline" size="sm" onClick={requote}>
                  {labels.retry}
                </Button>
              </div>
            ) : (
              current?.parcels.map((parcel) => (
                <fieldset
                  key={parcel.parcelIndex}
                  className="space-y-2"
                  disabled={busy}
                  data-tf-parcel-rate-list={parcel.parcelIndex}
                >
                  <legend className="mb-2 text-sm font-medium text-[var(--tf-text-primary)]">
                    {copy.parcel} {parcel.parcelIndex + 1}
                  </legend>
                  {parcel.alreadyBought ? (
                    <p className="text-sm text-[var(--tf-text-secondary)]">
                      {labels.alreadyBought}
                    </p>
                  ) : null}
                  {parcel.rates.map((rate) => {
                    const checked = choices[parcel.parcelIndex] === rate.objectId;
                    const selectable = rate.withinAllowance || rate.extraPence > 0;
                    return (
                      <label
                        key={rate.objectId}
                        className={`flex items-start gap-3 rounded-lg border px-3 py-2 text-sm ${
                          checked
                            ? "border-[var(--copalla-navy)] bg-[var(--tf-bg-page)]"
                            : "border-[var(--tf-border)]"
                        } ${
                          selectable
                            ? "cursor-pointer text-[var(--tf-text-primary)]"
                            : "cursor-not-allowed text-[var(--tf-text-muted)]"
                        }`}
                      >
                        <input
                          type="radio"
                          name={`parcel-rate-${parcel.parcelIndex}`}
                          className="mt-1"
                          value={rate.objectId}
                          checked={checked}
                          disabled={!selectable}
                          onChange={() => {
                            setExtraAgreed(false);
                            setChoices((prev) => ({
                              ...prev,
                              [parcel.parcelIndex]: rate.objectId,
                            }));
                          }}
                        />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span>
                            {rate.carrier} {rate.service} -{" "}
                            <span className="font-sans tabular-nums">
                              {formatPence(rate.pricePence)}
                            </span>{" "}
                            - {labels.days(rate.estimatedDays)}
                          </span>
                          {rate.extraPence > 0 ? (
                            <span className="text-xs font-sans tabular-nums">
                              {labels.extraCharged(
                                formatLabelPence(rate.extraPence, lang),
                              )}
                            </span>
                          ) : rate.withinAllowance ? null : (
                            <span className="text-xs">{labels.overAllowance}</span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              ))
            )}
          </div>
          {extraTotal > 0 ? (
            <label className="flex items-start gap-2 text-sm text-[var(--tf-text-primary)]">
              <input
                type="checkbox"
                className="mt-1"
                checked={extraAgreed}
                disabled={busy}
                onChange={(event) => setExtraAgreed(event.target.checked)}
              />
              <span>
                {labels.extraAgree(formatLabelPence(extraTotal, lang))}
              </span>
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy || !canBuy}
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
      ) : hasPlan && !biggerOpen ? (
        <div className="space-y-3" data-tf-packing-plan>
          {quotedParcels.map((parcel, index) => (
            <p
              key={`${parcel.size}-${index}`}
              className="text-sm text-[var(--tf-text-primary)]"
            >
              {copy.parcel} {index + 1}: {copy[parcel.size]} ·{" "}
              <span className="tabular-nums">{parcel.weightGrams} g</span>
            </p>
          ))}
          <Button
            type="button"
            disabled={busy}
            onClick={() => void markPacked(true)}
          >
            {copy.packedAsPlanned}
          </Button>
          <button
            type="button"
            disabled={busy}
            className="block text-left text-sm font-medium text-[var(--copalla-teal)] underline underline-offset-4"
            onClick={() => {
              setDrafts(toDraft(quotedParcels));
              setError(null);
              setBiggerOpen(true);
            }}
          >
            {copy.useBigger}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {hasPlan ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">{copy.biggerHelp}</p>
          ) : null}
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
                    {(quotedParcels[index]
                      ? sizesFromPlan(quotedParcels[index].size)
                      : SIZE_CLASSES
                    ).map((size) => (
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
                  {hasPlan ? (
                    <p className="text-xs tabular-nums text-[var(--tf-text-muted)]">
                      {copy.maxWeight(PARCEL_MAX_GRAMS[draft.size])}
                    </p>
                  ) : null}
                </div>
              </div>
              {!hasPlan && drafts.length > 1 ? (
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
          {!hasPlan && drafts.length < 10 ? (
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
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy}
              onClick={() => void markPacked()}
            >
              {copy.markPacked}
            </Button>
            {hasPlan ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setBiggerOpen(false);
                }}
              >
                {copy.cancel}
              </Button>
            ) : null}
          </div>
        </div>
      )}

      {error ? (
        <p className="text-sm text-tradeflow-status-danger-text" role="alert">
          {error} {manualDispatch ? `${labels.pickAnother}. ` : null}
          {retry ? (
            <button
              type="button"
              className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
              onClick={() => void buyLabels()}
            >
              {labels.retry}
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
