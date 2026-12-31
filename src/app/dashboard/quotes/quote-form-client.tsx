"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatGbpPence } from "@/lib/money/gbp";
import { quoteAmountDueNowPence, quoteTotalPence, type QuoteDepositType } from "@/lib/quotes/amount-due";
import { quotesCopy } from "@/lib/quotes/copy";
import { poundsInputToPence } from "@/lib/inventory/cost-input";

type LineDraft = { description: string; quantity: string; unitPounds: string };

type CustomerOption = { id: string; name: string | null; phone_e164: string };

export function QuoteFormClient({
  lang,
  quoteId,
  status,
  defaultValidDays,
  customers,
  initial,
  bookingHref,
  publicLink,
  showNotDelivered,
}: {
  lang: "en" | "fr";
  quoteId?: string;
  status: string;
  defaultValidDays: number;
  customers: CustomerOption[];
  initial?: {
    customerId: string;
    buyerName: string;
    buyerPhone: string;
    buyerLang: "en" | "fr";
    title: string;
    notes: string;
    durationMinutes: string;
    depositType: QuoteDepositType;
    depositValue: string;
    validDays: number;
    lines: LineDraft[];
  };
  bookingHref?: string | null;
  publicLink?: string | null;
  showNotDelivered?: boolean;
}) {
  const copy = quotesCopy(lang);
  const router = useRouter();
  const readOnly = status === "booked" || status === "cancelled";
  const draft = status === "draft" || !quoteId;
  const [customerId, setCustomerId] = useState(initial?.customerId ?? "");
  const [buyerName, setBuyerName] = useState(initial?.buyerName ?? "");
  const [buyerPhone, setBuyerPhone] = useState(initial?.buyerPhone ?? "");
  const [buyerLang, setBuyerLang] = useState<"en" | "fr">(initial?.buyerLang ?? "en");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [durationMinutes, setDurationMinutes] = useState(initial?.durationMinutes ?? "60");
  const [depositType, setDepositType] = useState<QuoteDepositType>(initial?.depositType ?? "percent");
  const [depositValue, setDepositValue] = useState(initial?.depositValue ?? "30");
  const [validDays, setValidDays] = useState(String(initial?.validDays ?? defaultValidDays));
  const [lines, setLines] = useState<LineDraft[]>(
    initial?.lines?.length ? initial.lines : [{ description: "", quantity: "1", unitPounds: "" }],
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [notDelivered, setNotDelivered] = useState(Boolean(showNotDelivered));
  const [busy, setBusy] = useState(false);

  const parsedLines = useMemo(
    () =>
      lines.map((line) => ({
        quantity: Number(line.quantity) || 0,
        unitPricePence: poundsInputToPence(line.unitPounds || "0") ?? 0,
      })),
    [lines],
  );
  const totalPence = quoteTotalPence(parsedLines);
  const depositNumber =
    depositType === "fixed"
      ? (poundsInputToPence(depositValue || "0") ?? 0)
      : Number(depositValue) || 0;
  const dueNow = quoteAmountDueNowPence({
    totalPence,
    depositType,
    depositValue: depositNumber,
  });

  function payload() {
    return {
      quoteId,
      customerId: customerId || null,
      buyerName,
      buyerPhone,
      buyerLang,
      title,
      notes,
      durationMinutes: Number(durationMinutes),
      depositType,
      depositValue: depositNumber,
      validDays: Number(validDays),
      lines: lines.map((line) => ({
        description: line.description,
        quantity: Number(line.quantity),
        unitPricePence: poundsInputToPence(line.unitPounds || "0") ?? 0,
      })),
    };
  }

  async function save(): Promise<string | null> {
    const response = await fetch("/api/dashboard/quotes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    const body = (await response.json()) as { ok?: boolean; quoteId?: string; error?: string };
    if (!response.ok || !body.ok || !body.quoteId) {
      throw new Error(body.error || "Could not save.");
    }
    return body.quoteId;
  }

  async function onSave() {
    setBusy(true);
    setError(null);
    try {
      const id = await save();
      setNotice(copy.saved);
      router.push(`/dashboard/quotes/${id}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  async function onSend() {
    setBusy(true);
    setError(null);
    try {
      const id = draft ? await save() : quoteId;
      if (!id) throw new Error("Could not save.");
      const response = await fetch(`/api/dashboard/quotes/${id}/send`, { method: "POST" });
      const body = (await response.json()) as {
        ok?: boolean;
        error?: string;
        notDelivered?: boolean;
      };
      if (!response.ok || !body.ok) throw new Error(body.error || "Could not send.");
      setNotDelivered(Boolean(body.notDelivered));
      router.push(`/dashboard/quotes/${id}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send.");
    } finally {
      setBusy(false);
    }
  }

  async function onRevise() {
    if (!quoteId) return;
    setBusy(true);
    const response = await fetch(`/api/dashboard/quotes/${quoteId}/revise`, { method: "POST" });
    const body = (await response.json()) as { ok?: boolean; quoteId?: string; error?: string };
    setBusy(false);
    if (!response.ok || !body.ok || !body.quoteId) {
      setError(body.error || "Could not revise.");
      return;
    }
    router.push(`/dashboard/quotes/${body.quoteId}`);
  }

  async function onVoid() {
    if (!quoteId) return;
    setBusy(true);
    const response = await fetch(`/api/dashboard/quotes/${quoteId}/void`, { method: "POST" });
    const body = (await response.json()) as { ok?: boolean; error?: string };
    setBusy(false);
    if (!response.ok || !body.ok) {
      setError(body.error || "Could not void.");
      return;
    }
    router.push("/dashboard/quotes");
    router.refresh();
  }

  return (
    <div className="max-w-lg space-y-4">
      <Link href="/dashboard/quotes" className="text-sm underline">
        {copy.back}
      </Link>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {notice ? <p className="text-sm">{notice}</p> : null}
      {notDelivered ? (
        <p className="rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text">
          {copy.notDelivered}
        </p>
      ) : null}
      {readOnly ? <p className="text-sm">{copy.readOnly}</p> : null}
      {bookingHref ? (
        <Link href={bookingHref} className="text-sm underline">
          {copy.viewBooking}
        </Link>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="customer">{copy.pickCustomer}</Label>
        <select
          id="customer"
          disabled={!draft}
          className="flex min-h-11 w-full rounded-lg border px-3 text-sm"
          value={customerId}
          onChange={(event) => {
            const id = event.target.value;
            setCustomerId(id);
            const found = customers.find((row) => row.id === id);
            if (found) {
              setBuyerName(found.name ?? "");
              setBuyerPhone(found.phone_e164);
            }
          }}
        >
          <option value="">{copy.newCustomer}</option>
          {customers.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name || row.phone_e164}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="buyer-name">{copy.name}</Label>
        <Input id="buyer-name" className="min-h-11" disabled={!draft} value={buyerName} onChange={(e) => setBuyerName(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="buyer-phone">{copy.phone}</Label>
        <Input id="buyer-phone" className="min-h-11" disabled={!draft} value={buyerPhone} onChange={(e) => setBuyerPhone(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="buyer-lang">{copy.language}</Label>
        <select
          id="buyer-lang"
          disabled={!draft}
          className="flex min-h-11 w-full rounded-lg border px-3 text-sm"
          value={buyerLang}
          onChange={(e) => setBuyerLang(e.target.value === "fr" ? "fr" : "en")}
        >
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="title">{copy.titleLabel}</Label>
        <Input id="title" className="min-h-11" disabled={!draft} value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>

      <div className="space-y-3">
        {lines.map((line, index) => (
          <div key={index} className="space-y-2 rounded-xl border p-3">
            <Input
              disabled={!draft}
              placeholder={copy.lineDescription}
              value={line.description}
              onChange={(e) =>
                setLines((current) =>
                  current.map((row, i) => (i === index ? { ...row, description: e.target.value } : row)),
                )
              }
            />
            <div className="grid grid-cols-2 gap-2">
              <Input
                disabled={!draft}
                inputMode="numeric"
                placeholder={copy.qty}
                value={line.quantity}
                onChange={(e) =>
                  setLines((current) =>
                    current.map((row, i) => (i === index ? { ...row, quantity: e.target.value } : row)),
                  )
                }
              />
              <Input
                disabled={!draft}
                inputMode="decimal"
                placeholder={copy.unitPrice}
                value={line.unitPounds}
                onChange={(e) =>
                  setLines((current) =>
                    current.map((row, i) => (i === index ? { ...row, unitPounds: e.target.value } : row)),
                  )
                }
              />
            </div>
            {draft && lines.length > 1 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
              >
                {copy.remove}
              </Button>
            ) : null}
          </div>
        ))}
        {draft ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setLines((current) => [...current, { description: "", quantity: "1", unitPounds: "" }])}
          >
            {copy.addLine}
          </Button>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="notes">{copy.notes}</Label>
        <textarea
          id="notes"
          disabled={!draft}
          maxLength={500}
          className="min-h-20 w-full rounded-lg border px-3 py-2 text-sm"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="duration">{copy.duration}</Label>
        <Input id="duration" className="min-h-11" disabled={!draft} value={durationMinutes} onChange={(e) => setDurationMinutes(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="deposit-type">{copy.deposit}</Label>
        <select
          id="deposit-type"
          disabled={!draft}
          className="flex min-h-11 w-full rounded-lg border px-3 text-sm"
          value={depositType}
          onChange={(e) => setDepositType(e.target.value as QuoteDepositType)}
        >
          <option value="none">{copy.depositNone}</option>
          <option value="fixed">{copy.depositFixed}</option>
          <option value="percent">{copy.depositPercent}</option>
        </select>
      </div>
      {depositType !== "none" ? (
        <Input
          className="min-h-11"
          disabled={!draft}
          value={depositValue}
          onChange={(e) => setDepositValue(e.target.value)}
        />
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor="valid-days">{copy.validity}</Label>
        <select
          id="valid-days"
          disabled={!draft}
          className="flex min-h-11 w-full rounded-lg border px-3 text-sm"
          value={validDays}
          onChange={(e) => setValidDays(e.target.value)}
        >
          {[7, 14, 30].map((value) => (
            <option key={value} value={value}>
              {copy.days(value)}
            </option>
          ))}
        </select>
      </div>

      <p className="font-sans tabular-nums">
        {copy.total}: {formatGbpPence(totalPence, lang)}
      </p>
      <p className="font-sans tabular-nums">
        {copy.dueNow}: {formatGbpPence(dueNow, lang)}
      </p>

      <div className="flex flex-wrap gap-2">
        {draft ? (
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => void onSave()}>
            {copy.saveDraft}
          </Button>
        ) : null}
        {draft || status === "sent" ? (
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => void onSend()}>
            {status === "sent" ? copy.resend : copy.send}
          </Button>
        ) : null}
        {publicLink ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              void navigator.clipboard.writeText(publicLink);
              setNotice(copy.copied);
            }}
          >
            {copy.copyLink}
          </Button>
        ) : null}
        {status === "sent" || status === "expired" ? (
          <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => void onRevise()}>
            {copy.revise}
          </Button>
        ) : null}
        {status === "draft" || status === "sent" || status === "expired" ? (
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void onVoid()}>
            {copy.voidQuote}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
