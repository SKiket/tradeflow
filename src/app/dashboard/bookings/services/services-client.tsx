"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { bookingsCopy } from "@/lib/bookings/copy";
import { friendlyBookingDbError } from "@/lib/bookings/errors";
import { amountDueNowPence } from "@/lib/bookings/payment-due";
import { parseServiceDraft, type ServiceDraft } from "@/lib/bookings/service-input";
import type { DepositType, PaymentMode } from "@/lib/bookings/types";
import { formatPence, penceToPoundsInput } from "@/lib/orders/display";
import { createClient } from "@/lib/supabase/client";

export type ServiceListItem = {
  id: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  buffer_minutes: number;
  price_pence: number;
  payment_mode: PaymentMode;
  deposit_type: DepositType;
  deposit_value: number;
  active: boolean;
};

const emptyDraft = (): ServiceDraft => ({
  name: "",
  description: "",
  durationMinutes: "30",
  bufferMinutes: "0",
  pricePounds: "0.00",
  paymentMode: "deposit",
  depositType: "percent",
  depositPercent: "30",
  depositPounds: "5.00",
});

function draftFrom(service: ServiceListItem): ServiceDraft {
  return {
    name: service.name,
    description: service.description ?? "",
    durationMinutes: String(service.duration_minutes),
    bufferMinutes: String(service.buffer_minutes),
    pricePounds: penceToPoundsInput(service.price_pence),
    paymentMode: service.price_pence === 0 ? "full" : service.payment_mode,
    depositType: service.deposit_type,
    depositPercent: service.deposit_type === "percent" ? String(service.deposit_value || 30) : "30",
    depositPounds:
      service.deposit_type === "fixed" ? penceToPoundsInput(service.deposit_value || 0) : "5.00",
  };
}

export function ServicesClient({
  lang,
  businessId,
  services,
}: {
  lang: "en" | "fr";
  businessId: string;
  services: ServiceListItem[];
}) {
  const copy = bookingsCopy(lang);
  const router = useRouter();
  const [editing, setEditing] = useState<ServiceListItem | "new" | null>(
    services.length === 0 ? "new" : null,
  );
  const [draft, setDraft] = useState<ServiceDraft>(emptyDraft());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const parsed = parseServiceDraft(draft);
  const preview = useMemo(() => {
    if (!parsed.ok) return null;
    const due = amountDueNowPence({
      pricePence: parsed.value.price_pence,
      paymentMode: parsed.value.payment_mode,
      depositType: parsed.value.deposit_type,
      depositValue: parsed.value.deposit_value,
    });
    return {
      now: formatPence(due),
      later: formatPence(parsed.value.price_pence - due),
    };
  }, [parsed]);

  function startNew() {
    setDraft(emptyDraft());
    setEditing("new");
    setError(null);
  }

  function startEdit(service: ServiceListItem) {
    setDraft(draftFrom(service));
    setEditing(service);
    setError(null);
  }

  async function save() {
    const next = parseServiceDraft(draft);
    if (!next.ok) {
      setError(next.error);
      return;
    }
    setSaving(true);
    setError(null);
    const supabase = createClient();

    if (editing && editing !== "new") {
      const { error: updateError } = await supabase
        .from("services")
        .update(next.value)
        .eq("id", editing.id)
        .eq("business_id", businessId);
      setSaving(false);
      if (updateError) {
        setError(friendlyBookingDbError(updateError.message));
        return;
      }
    } else {
      const { error: insertError } = await supabase.from("services").insert({
        ...next.value,
        business_id: businessId,
        active: true,
      });
      setSaving(false);
      if (insertError) {
        setError(friendlyBookingDbError(insertError.message));
        return;
      }
    }
    setEditing(null);
    router.refresh();
  }

  async function archive(service: ServiceListItem) {
    const supabase = createClient();
    const { error: updateError } = await supabase
      .from("services")
      .update({ active: false, deleted_at: new Date().toISOString() })
      .eq("id", service.id)
      .eq("business_id", businessId);
    if (updateError) {
      setError(friendlyBookingDbError(updateError.message));
      return;
    }
    router.refresh();
  }

  const priceZero = (parsed.ok && parsed.value.price_pence === 0) || draft.pricePounds.trim() === "0" || draft.pricePounds.trim() === "0.00";

  return (
    <div className="space-y-4">
      {services.length === 0 && editing !== "new" ? (
        <div className="rounded-xl border p-4">
          <p className="text-sm text-muted-foreground">{copy.emptyServices}</p>
          <Button className="mt-3 min-h-11" onClick={startNew}>
            {copy.addFirstService}
          </Button>
        </div>
      ) : (
        <Button className="min-h-11" onClick={startNew}>
          {copy.addService}
        </Button>
      )}

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      {editing ? (
        <form
          className="space-y-3 rounded-xl border p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h2 className="text-base font-semibold">
            {editing === "new" ? copy.addService : copy.editService}
          </h2>
          <div className="space-y-1.5">
            <Label htmlFor="service-name">{copy.name}</Label>
            <Input
              id="service-name"
              className="min-h-11"
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="service-description">{copy.description}</Label>
            <textarea
              id="service-description"
              className="flex min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
              value={draft.description}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="service-duration">{copy.duration}</Label>
              <Input
                id="service-duration"
                className="min-h-11"
                inputMode="numeric"
                value={draft.durationMinutes}
                onChange={(event) => setDraft({ ...draft, durationMinutes: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="service-buffer">{copy.buffer}</Label>
              <Input
                id="service-buffer"
                className="min-h-11"
                inputMode="numeric"
                value={draft.bufferMinutes}
                onChange={(event) => setDraft({ ...draft, bufferMinutes: event.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="service-price">{copy.price}</Label>
              <Input
                id="service-price"
                className="min-h-11"
                inputMode="decimal"
                value={draft.pricePounds}
                onChange={(event) => {
                  const pricePounds = event.target.value;
                  setDraft({
                    ...draft,
                    pricePounds,
                    paymentMode: pricePounds.trim() === "0" || pricePounds.trim() === "0.00" ? "full" : draft.paymentMode,
                  });
                }}
              />
            </div>
          </div>
          {priceZero ? (
            <p className="text-sm text-muted-foreground">{copy.freeForcesFull}</p>
          ) : (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{copy.customerPays}</legend>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  checked={draft.paymentMode === "full"}
                  onChange={() => setDraft({ ...draft, paymentMode: "full" })}
                />
                {copy.fullPrice}
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  checked={draft.paymentMode === "deposit"}
                  onChange={() => setDraft({ ...draft, paymentMode: "deposit" })}
                />
                {copy.deposit}
              </label>
              {draft.paymentMode === "deposit" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      checked={draft.depositType === "percent"}
                      onChange={() => setDraft({ ...draft, depositType: "percent" })}
                    />
                    {copy.percentage}
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      checked={draft.depositType === "fixed"}
                      onChange={() => setDraft({ ...draft, depositType: "fixed" })}
                    />
                    {copy.fixed}
                  </label>
                  {draft.depositType === "percent" ? (
                    <Input
                      className="min-h-11"
                      inputMode="numeric"
                      value={draft.depositPercent}
                      onChange={(event) => setDraft({ ...draft, depositPercent: event.target.value })}
                    />
                  ) : (
                    <Input
                      className="min-h-11"
                      inputMode="decimal"
                      value={draft.depositPounds}
                      onChange={(event) => setDraft({ ...draft, depositPounds: event.target.value })}
                    />
                  )}
                </div>
              ) : null}
            </fieldset>
          )}
          {preview ? (
            <p className="font-sans text-sm tabular-nums">
              {copy.paysNow(preview.now, preview.later)}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={saving}>
              {copy.save}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(null)}>
              {copy.cancel}
            </Button>
          </div>
        </form>
      ) : null}

      <ul className="space-y-2">
        {services.map((service) => (
          <li key={service.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-4">
            <div>
              <p className="font-medium">
                {service.name}{" "}
                <span className="text-xs text-muted-foreground">
                  {service.active ? copy.active : copy.archived}
                </span>
              </p>
              <p className="font-sans text-sm tabular-nums text-muted-foreground">
                {service.duration_minutes} min · {formatPence(service.price_pence)}
              </p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" className="min-h-11" onClick={() => startEdit(service)}>
                {copy.editService}
              </Button>
              {service.active ? (
                <Button variant="outline" className="min-h-11" onClick={() => void archive(service)}>
                  {copy.archive}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
