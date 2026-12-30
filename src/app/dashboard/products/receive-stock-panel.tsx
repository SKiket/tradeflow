"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  parseReceiveQuantity,
  poundsInputToPence,
  receivePreview,
} from "@/lib/inventory/cost-input";
import {
  inventoryCopy,
  resolveInventoryLang,
} from "@/lib/inventory/movements-copy";
import {
  ReceiveStockError,
  receiveStock,
  setOpeningCost,
} from "@/lib/inventory/receive-stock";
import { formatPence } from "@/lib/orders/display";
import { createClient } from "@/lib/supabase/client";

export const STOCK_RECEIVED_EVENT = "tf-stock-received";

function errorText(
  copy: ReturnType<typeof inventoryCopy>,
  error: unknown,
): string {
  if (error instanceof ReceiveStockError) {
    if (error.code === "not_found") return copy.errors.notFound;
    if (error.code === "not_allowed") return copy.errors.notAllowed;
    if (error.code === "invalid_input" && /already set/i.test(error.message)) {
      return copy.errors.alreadySet;
    }
    if (error.code === "invalid_input") return copy.errors.cost;
  }
  return copy.errors.failed;
}

async function refetchVariantStock(variantId: string) {
  const { data, error } = await createClient()
    .from("product_variants")
    .select("stock_quantity, avg_cost_pence")
    .eq("id", variantId)
    .maybeSingle();
  if (error || !data || typeof data.stock_quantity !== "number") return null;
  return {
    stock: data.stock_quantity as number,
    avgCostPence:
      typeof data.avg_cost_pence === "number" ? data.avg_cost_pence : null,
  };
}

export function ReceiveStockPanel({
  variantId,
  stock,
  avgCostPence,
  lang,
  disabled,
  onReceived,
  onCostSet,
}: {
  variantId: string;
  stock: number;
  avgCostPence: number | null;
  lang: string;
  disabled?: boolean;
  onReceived: (next: { stock: number; avgCostPence: number }) => void;
  onCostSet: (avgCostPence: number) => void;
}) {
  const copy = inventoryCopy(resolveInventoryLang(lang));
  const [open, setOpen] = useState(false);
  const [costOpen, setCostOpen] = useState(false);
  const [quantity, setQuantity] = useState("");
  const [cost, setCost] = useState("");
  const [supplier, setSupplier] = useState("");
  const [reference, setReference] = useState("");
  const [opening, setOpening] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qty = parseReceiveQuantity(quantity);
  const unitCost = poundsInputToPence(cost);
  const preview =
    qty != null && unitCost != null
      ? receivePreview({
          stock,
          avgCostPence,
          quantity: qty,
          unitCostPence: unitCost,
        })
      : null;

  async function saveReceipt() {
    if (saving) return;
    setError(null);
    if (qty == null) {
      setError(copy.errors.quantity);
      return;
    }
    if (unitCost == null) {
      setError(copy.errors.cost);
      return;
    }
    if (supplier.trim().length > 80 || reference.trim().length > 80) {
      setError(copy.errors.tooLong);
      return;
    }
    setSaving(true);
    try {
      const result = await receiveStock(createClient(), {
        variantId,
        quantity: qty,
        unitCostPence: unitCost,
        supplier: supplier.trim() || null,
        reference: reference.trim() || null,
      });
      const fresh = await refetchVariantStock(variantId);
      onReceived({
        stock: fresh?.stock ?? result.stockAfter,
        avgCostPence:
          typeof fresh?.avgCostPence === "number"
            ? fresh.avgCostPence
            : result.avgCostPence,
      });
      window.dispatchEvent(
        new CustomEvent(STOCK_RECEIVED_EVENT, { detail: { variantId } }),
      );
      setOpen(false);
      setQuantity("");
      setCost("");
      setSupplier("");
      setReference("");
    } catch (caught) {
      setError(errorText(copy, caught));
    } finally {
      setSaving(false);
    }
  }

  async function saveOpeningCost() {
    if (saving) return;
    setError(null);
    const pence = poundsInputToPence(opening);
    if (pence == null) {
      setError(copy.errors.cost);
      return;
    }
    setSaving(true);
    try {
      await setOpeningCost(createClient(), variantId, pence);
      const fresh = await refetchVariantStock(variantId);
      onCostSet(
        typeof fresh?.avgCostPence === "number" ? fresh.avgCostPence : pence,
      );
      setCostOpen(false);
      setOpening("");
    } catch (caught) {
      setError(errorText(copy, caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 sm:col-span-2" data-tf-receive-stock={variantId}>
      <p className="text-sm text-[var(--tf-text-primary)]">
        {avgCostPence == null ? (
          <>
            {copy.costNotSet}
            {!costOpen ? (
              <>
                {" · "}
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center text-[var(--copalla-teal)] underline-offset-4 hover:underline"
                  disabled={disabled || saving}
                  onClick={() => {
                    setCostOpen(true);
                    setError(null);
                  }}
                >
                  {copy.setCost}
                </button>
              </>
            ) : null}
          </>
        ) : (
          <span className="font-sans tabular-nums">
            {copy.averageCost(formatPence(avgCostPence))}
          </span>
        )}
      </p>

      {costOpen && avgCostPence == null ? (
        <div className="space-y-2 rounded-xl border border-[var(--tf-border)] p-3">
          <Label htmlFor={`opening-cost-${variantId}`}>{copy.openingCostPrompt}</Label>
          <Input
            id={`opening-cost-${variantId}`}
            inputMode="decimal"
            value={opening}
            onChange={(event) => setOpening(event.target.value)}
            disabled={saving}
            className="h-11 max-w-xs"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="lg" disabled={saving} onClick={() => void saveOpeningCost()}>
              {saving ? copy.saving : copy.saveCost}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={saving}
              onClick={() => {
                setCostOpen(false);
                setError(null);
              }}
            >
              {copy.cancel}
            </Button>
          </div>
        </div>
      ) : null}

      {!open ? (
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={disabled || saving}
          aria-expanded={false}
          onClick={() => {
            setOpen(true);
            setError(null);
          }}
        >
          {copy.receiveStock}
        </Button>
      ) : (
        <div className="space-y-3 rounded-xl border border-[var(--tf-border)] p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`receive-qty-${variantId}`}>{copy.quantityReceived}</Label>
              <Input
                id={`receive-qty-${variantId}`}
                inputMode="numeric"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                disabled={saving}
                className="h-11"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`receive-cost-${variantId}`}>{copy.costPerUnit}</Label>
              <Input
                id={`receive-cost-${variantId}`}
                inputMode="decimal"
                value={cost}
                onChange={(event) => setCost(event.target.value)}
                disabled={saving}
                className="h-11"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`receive-supplier-${variantId}`}>{copy.supplier}</Label>
              <Input
                id={`receive-supplier-${variantId}`}
                maxLength={80}
                value={supplier}
                onChange={(event) => setSupplier(event.target.value)}
                disabled={saving}
                className="h-11"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`receive-ref-${variantId}`}>{copy.reference}</Label>
              <Input
                id={`receive-ref-${variantId}`}
                maxLength={80}
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                disabled={saving}
                className="h-11"
              />
            </div>
          </div>
          {preview ? (
            <p
              className="text-sm font-sans tabular-nums text-[var(--tf-text-secondary)]"
              data-tf-receive-preview
              aria-live="polite"
            >
              {preview.avgBefore == null
                ? copy.previewNoCost(
                    preview.stockBefore,
                    preview.stockAfter,
                    formatPence(preview.avgAfter),
                  )
                : copy.preview(
                    preview.stockBefore,
                    preview.stockAfter,
                    formatPence(preview.avgBefore),
                    formatPence(preview.avgAfter),
                  )}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="lg" disabled={saving} onClick={() => void saveReceipt()}>
              {saving ? copy.saving : copy.saveReceipt}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={saving}
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
            >
              {copy.cancel}
            </Button>
          </div>
        </div>
      )}

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
