"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPence, poundsToPence, penceToPoundsInput } from "@/lib/orders/display";
import { t } from "@/lib/i18n";
import {
  canExtendCollectBy,
  collectPrimaryAction,
} from "@/lib/orders/ready-for-collection";
import { RETURN_REASON_LABEL, parseReturnReason } from "@/lib/orders/return-reasons";
import { ORDER_STATUS, REFUNDABLE_STATUSES } from "@/lib/orders/status";

type QuotedRate = {
  objectId: string;
  carrier: string;
  service: string;
  amount: string;
  currency: string;
  estimatedDays: number | null;
};

export type OrderActionsProps = {
  orderId: string;
  returnSlipUrl: string;
  status: string;
  totalPence: number;
  refundedAmountPence: number;
  hasPaymentIntent: boolean;
  disputeOpen?: boolean;
  returnReason: string | null;
  returnReasonDetail: string | null;
  returnNotes: string | null;
  returnAutoApproved: boolean;
  /** Buyer delivery choice from checkout (collect | delivery | null). */
  deliveryMethod?: string | null;
  /** When the order was marked delivered/collected. */
  deliveredAt?: string | null;
  /** When the buyer was told the collect order is ready. */
  readyForCollectionAt?: string | null;
  /** False when the ready_for_collection_at column is not applied yet. */
  readyForCollectionAvailable?: boolean;
  /** False when the collect_by column is not applied yet. */
  collectByAvailable?: boolean;
  lang?: "en" | "fr";
  /** Show restock checkbox when the order has at least one tracked variant. */
  hasTrackedInventory?: boolean;
  restockCopy?: {
    addBackToStock: string;
    addBackHelper: string;
  };
};

const BTN_DANGER =
  "border-tradeflow-status-danger-border bg-tradeflow-status-danger text-tradeflow-status-danger-text hover:bg-tradeflow-status-danger focus-visible:border-tradeflow-status-danger-border";

function apiErrorMessage(json: unknown, status: number): string {
  if (json && typeof json === "object" && "error" in json) {
    const error = (json as { error: unknown }).error;
    if (typeof error === "string" && error.trim()) return error;
  }
  return `Request failed (${status})`;
}

async function postAction(
  path: string,
  body?: Record<string, unknown>,
): Promise<{ ok: true; json: Record<string, unknown> }> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const json = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok || json.ok === false) {
    throw new Error(apiErrorMessage(json, response.status));
  }
  return { ok: true, json };
}

function formatRatePrice(amount: string, currency: string) {
  const value = Number.parseFloat(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency}`;
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: currency || "GBP",
    }).format(value);
  } catch {
    return `${amount} ${currency}`;
  }
}

function formatEta(days: number | null) {
  if (days === null) return "Transit time not quoted";
  if (days === 1) return "1 day";
  return `${days} days`;
}

export function OrderActions({
  orderId,
  returnSlipUrl,
  status,
  totalPence,
  refundedAmountPence,
  hasPaymentIntent,
  disputeOpen = false,
  returnReason,
  returnReasonDetail,
  returnNotes,
  returnAutoApproved,
  deliveryMethod = null,
  deliveredAt = null,
  readyForCollectionAt = null,
  readyForCollectionAvailable = false,
  collectByAvailable = false,
  lang = "en",
  hasTrackedInventory = false,
  restockCopy = {
    addBackToStock: "Add back to stock",
    addBackHelper: "Untick if the goods are damaged or can't be resold.",
  },
}: OrderActionsProps) {
  const router = useRouter();
  const remainingPence = Math.max(0, totalPence - (refundedAmountPence ?? 0));
  const remainingPounds = penceToPoundsInput(remainingPence);
  const [addBackToStock, setAddBackToStock] = useState(true);

  const isCollect = deliveryMethod === "collect";
  // Delivery orders buy labels from the Packing section; this is for legacy orders.
  const canDispatch =
    status === ORDER_STATUS.PAID && !isCollect && deliveryMethod !== "delivery";
  const canCollect = status === ORDER_STATUS.PAID && isCollect;
  const collectAction = collectPrimaryAction({
    status,
    deliveryMethod,
    readyForCollectionAt,
    columnAvailable: readyForCollectionAvailable,
  });
  const readyCopy =
    lang === "fr"
      ? {
          button: "Prêt pour le retrait",
          sending: "Envoi…",
          sent: "Message prêt envoyé",
        }
      : {
          button: "Ready for collection",
          sending: "Sending…",
          sent: "Ready message sent",
        };
  const canDeliver = status === ORDER_STATUS.DISPATCHED && !isCollect;
  const canDecideReturn = status === ORDER_STATUS.RETURN_REQUESTED;
  const canMarkReturned = status === ORDER_STATUS.RETURN_APPROVED;
  const canRefund =
    !disputeOpen &&
    hasPaymentIntent &&
    remainingPence > 0 &&
    (REFUNDABLE_STATUSES as readonly string[]).includes(status);

  const parsedReason = parseReturnReason(returnReason);
  const reasonLabel = parsedReason
    ? RETURN_REASON_LABEL[parsedReason]
    : returnReason;

  const [rates, setRates] = useState<QuotedRate[]>([]);
  const [shipmentId, setShipmentId] = useState<string | null>(null);
  const [weightGrams, setWeightGrams] = useState<number | null>(null);
  const [selectedRateId, setSelectedRateId] = useState<string | null>(null);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [ratesError, setRatesError] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState(remainingPounds);
  const [prevRemainingPence, setPrevRemainingPence] = useState(remainingPence);
  const [refundReason, setRefundReason] = useState("");
  const [decisionNotes, setDecisionNotes] = useState("");
  const [pending, setPending] = useState<
    | "dispatch"
    | "deliver"
    | "collect"
    | "ready"
    | "extend"
    | "refund"
    | "approve"
    | "decline"
    | "returned"
    | null
  >(null);
  const [extendArmed, setExtendArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (remainingPence !== prevRemainingPence) {
    setPrevRemainingPence(remainingPence);
    setRefundAmount(penceToPoundsInput(remainingPence));
  }

  const loadRates = useCallback(async () => {
    setRatesLoading(true);
    setRatesError(null);
    try {
      const { json } = await postAction(`/api/orders/${orderId}/shipping-rates`);
      const list = Array.isArray(json.rates) ? (json.rates as QuotedRate[]) : [];
      setRates(list);
      setShipmentId(typeof json.shipmentId === "string" ? json.shipmentId : null);
      setWeightGrams(typeof json.weightGrams === "number" ? json.weightGrams : null);
      setSelectedRateId(list[0]?.objectId ?? null);
    } catch (caught) {
      setRates([]);
      setShipmentId(null);
      setSelectedRateId(null);
      setRatesError(
        caught instanceof Error ? caught.message : String(caught),
      );
    } finally {
      setRatesLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (canDispatch) {
      void loadRates();
    }
  }, [canDispatch, loadRates]);

  const typedRefundPence = poundsToPence(refundAmount);
  const refundOverCap =
    typedRefundPence !== null && typedRefundPence > remainingPence;
  const selectedRate = rates.find((rate) => rate.objectId === selectedRateId);

  const showAutoApprovedLabel =
    returnAutoApproved &&
    (status === ORDER_STATUS.RETURN_APPROVED ||
      status === ORDER_STATUS.RETURNED);

  if (
    !canDispatch &&
    !canCollect &&
    !canDeliver &&
    !canRefund &&
    !disputeOpen &&
    !canDecideReturn &&
    !canMarkReturned &&
    !showAutoApprovedLabel &&
    !error &&
    !success &&
    !(isCollect && status === ORDER_STATUS.DELIVERED)
  ) {
    return null;
  }

  async function run(
    kind:
      | "dispatch"
      | "deliver"
      | "collect"
      | "ready"
      | "extend"
      | "refund"
      | "approve"
      | "decline"
      | "returned",
    work: () => Promise<void>,
  ) {
    setPending(kind);
    setExtendArmed(false);
    setError(null);
    setSuccess(null);
    try {
      await work();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(null);
    }
  }

  function markCollected() {
    void run("collect", async () => {
      await postAction(`/api/orders/${orderId}/collect`);
      setSuccess("Order marked as collected.");
    });
  }

  return (
    <section className="space-y-3 text-[var(--tf-text-primary)]">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
        Actions
      </h2>
      <div className="space-y-4 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4">
        {isCollect && status === ORDER_STATUS.DELIVERED ? (
          <p
            className="text-sm text-[var(--tf-text-secondary)]"
            data-tf-collect-note="collected"
          >
            Collect in person
            {deliveredAt ? (
              <>
                {" · "}
                Collected on{" "}
                {new Date(deliveredAt).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  timeZone: "Europe/London",
                })}
              </>
            ) : (
              " · Collected"
            )}
          </p>
        ) : null}

        {canCollect ? (
          <div className="space-y-3" data-tf-collect-note="ready">
            <p className="text-sm font-medium">Collect in person</p>
            <p className="text-xs text-[var(--tf-text-secondary)]">
              {t(
                collectAction === "ready"
                  ? "collect.help_ready"
                  : "collect.help_collected",
                lang,
              )}
            </p>
            {collectAction === "ready" ? (
              <Button
                type="button"
                disabled={pending !== null}
                onClick={() => {
                  void run("ready", async () => {
                    await postAction(
                      `/api/orders/${orderId}/ready-for-collection`,
                    );
                    setSuccess(readyCopy.sent);
                  });
                }}
                data-tf-ready-collection-button
              >
                {pending === "ready" ? readyCopy.sending : readyCopy.button}
              </Button>
            ) : readyForCollectionAvailable && readyForCollectionAt ? (
              <p
                className="text-sm text-[var(--tf-text-secondary)]"
                data-tf-ready-collection-sent
              >
                {readyCopy.sent}
                {" · "}
                {new Date(readyForCollectionAt).toLocaleString(
                  lang === "fr" ? "fr-FR" : "en-GB",
                  {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    timeZone: "Europe/London",
                  },
                )}
              </p>
            ) : null}
            {collectAction === "ready" ? (
              <div>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0 text-xs whitespace-normal text-left"
                  disabled={pending !== null}
                  onClick={markCollected}
                  data-tf-already-handed-over
                >
                  {pending === "collect"
                    ? "Updating…"
                    : t("collect.already_handed_over", lang)}
                </Button>
              </div>
            ) : collectAction === "collect" ? (
              <Button
                type="button"
                disabled={pending !== null}
                onClick={markCollected}
                data-tf-collect-button
              >
                {pending === "collect" ? "Updating…" : "Mark as collected"}
              </Button>
            ) : null}
            {collectByAvailable &&
            canExtendCollectBy({
              status,
              deliveryMethod,
              readyForCollectionAt,
            }) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending !== null}
                data-tf-extend-collect-by
                onClick={() => {
                  if (!extendArmed) {
                    setExtendArmed(true);
                    return;
                  }
                  void run("extend", async () => {
                    await postAction(
                      `/api/orders/${orderId}/extend-collect-by`,
                    );
                    setSuccess(t("collect.extend", lang));
                  });
                }}
              >
                {pending === "extend"
                  ? lang === "fr"
                    ? "Mise à jour…"
                    : "Updating…"
                  : extendArmed
                    ? t("collect.extend_confirm", lang)
                    : t("collect.extend", lang)}
              </Button>
            ) : null}
          </div>
        ) : null}

        {canDispatch && (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run("dispatch", async () => {
                if (!selectedRate) {
                  throw new Error("Select a shipping rate before dispatching.");
                }
                await postAction(`/api/orders/${orderId}/dispatch`, {
                  rateObjectId: selectedRate.objectId,
                  shipmentId: shipmentId ?? undefined,
                  carrier: selectedRate.carrier,
                });
                setSuccess("Label purchased and order marked as dispatched.");
              });
            }}
          >
            <p className="text-sm font-medium">Buy a shipping label</p>
            <p className="text-xs text-[var(--tf-text-secondary)]">
              Rates come from Shippo. Parcel is a single 20×15×10 cm box;
              weight is the sum of item weights.
              {weightGrams !== null ? ` Current parcel: ${weightGrams} g.` : ""}
            </p>
            {ratesLoading ? (
              <p className="text-sm text-[var(--tf-text-secondary)]">Fetching rates…</p>
            ) : ratesError ? (
              <div className="space-y-2">
                <p className="rounded-lg border border-tradeflow-status-danger-border bg-tradeflow-status-danger px-3 py-2 text-sm text-tradeflow-status-danger-text">
                  {ratesError}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending !== null || ratesLoading}
                  onClick={() => {
                    void loadRates();
                  }}
                >
                  {ratesLoading ? "Retrying…" : "Retry rates"}
                </Button>
              </div>
            ) : (
              <fieldset className="space-y-2" disabled={pending !== null}>
                <legend className="sr-only">Shipping rates</legend>
                {rates.map((rate) => (
                  <label
                    key={rate.objectId}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm ${
                      selectedRateId === rate.objectId
                        ? "border-[var(--copalla-navy)] bg-[var(--tf-bg-page)]"
                        : "border-[var(--tf-border)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="shippo-rate"
                      className="mt-1"
                      value={rate.objectId}
                      checked={selectedRateId === rate.objectId}
                      onChange={() => setSelectedRateId(rate.objectId)}
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium">
                        {rate.carrier} · {rate.service}
                      </span>
                      <span className="text-[var(--tf-text-secondary)]">
                        {formatRatePrice(rate.amount, rate.currency)} ·{" "}
                        {formatEta(rate.estimatedDays)}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            <Button
              type="submit"
             
              disabled={
                pending !== null ||
                ratesLoading ||
                Boolean(ratesError) ||
                !selectedRate
              }
            >
              {pending === "dispatch"
                ? "Purchasing label…"
                : "Purchase label and dispatch"}
            </Button>
          </form>
        )}

        {canDeliver && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run("deliver", async () => {
                await postAction(`/api/orders/${orderId}/deliver`);
                setSuccess("Order marked as delivered.");
              });
            }}
          >
            <Button type="submit" disabled={pending !== null}>
              {pending === "deliver" ? "Updating…" : "Mark as Delivered"}
            </Button>
          </form>
        )}

        {showAutoApprovedLabel && (
          <p className="rounded-lg border border-tradeflow-status-info-border bg-tradeflow-status-info px-3 py-2 text-sm text-tradeflow-status-info-text">
            Auto-approved — statutory cooling-off right
          </p>
        )}

        {canDecideReturn && (
          <div className="space-y-3">
            <p className="text-sm font-medium">Return request</p>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-[var(--tf-text-secondary)]">Reason</dt>
                <dd className="font-medium">{reasonLabel ?? "—"}</dd>
              </div>
              {returnReasonDetail?.trim() ? (
                <div>
                  <dt className="text-[var(--tf-text-secondary)]">Details</dt>
                  <dd className="mt-1 whitespace-pre-wrap">{returnReasonDetail}</dd>
                </div>
              ) : null}
              {returnNotes?.trim() ? (
                <div>
                  <dt className="text-[var(--tf-text-secondary)]">Notes</dt>
                  <dd className="mt-1 whitespace-pre-wrap">{returnNotes}</dd>
                </div>
              ) : null}
            </dl>
            <div className="space-y-1">
              <Label htmlFor="return-notes">Notes (optional)</Label>
              <Input
                id="return-notes"
                value={decisionNotes}
                onChange={(event) => setDecisionNotes(event.target.value)}
                placeholder="Shown internally"
                disabled={pending !== null}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
               
                disabled={pending !== null}
                onClick={() => {
                  void run("approve", async () => {
                    await postAction(`/api/orders/${orderId}/return-decision`, {
                      decision: "approve",
                      notes: decisionNotes.trim() || undefined,
                    });
                    setSuccess("Return approved. Buyer has been sent the return slip.");
                  });
                }}
              >
                {pending === "approve" ? "Approving…" : "Approve return"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={pending !== null}
                onClick={() => {
                  void run("decline", async () => {
                    await postAction(`/api/orders/${orderId}/return-decision`, {
                      decision: "decline",
                      notes: decisionNotes.trim() || undefined,
                    });
                    setSuccess("Return declined. Buyer has been notified.");
                  });
                }}
              >
                {pending === "decline" ? "Declining…" : "Decline return"}
              </Button>
            </div>
          </div>
        )}

        {canMarkReturned && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run("returned", async () => {
                const body = hasTrackedInventory
                  ? { restock: addBackToStock }
                  : undefined;
                await postAction(
                  `/api/orders/${orderId}/mark-returned`,
                  body,
                );
                setSuccess("Order marked as returned.");
              });
            }}
          >
            <p className="text-sm font-medium">Returned parcel</p>
            <p className="mt-1 break-all text-xs text-[var(--tf-text-secondary)]">
              Buyer tracking slip: {returnSlipUrl}
            </p>
            {hasTrackedInventory ? (
              <div className="mt-3 space-y-1">
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={addBackToStock}
                    disabled={pending !== null}
                    onChange={(event) =>
                      setAddBackToStock(event.target.checked)
                    }
                    data-tf-restock-checkbox
                  />
                  <span>{restockCopy.addBackToStock}</span>
                </label>
                <p className="pl-6 text-xs text-[var(--tf-text-secondary)]">
                  {restockCopy.addBackHelper}
                </p>
              </div>
            ) : null}
            <Button type="submit" className="mt-3" disabled={pending !== null}>
              {pending === "returned" ? "Updating…" : "Mark as Returned"}
            </Button>
          </form>
        )}

        {disputeOpen && (
          <div className="rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning p-3 text-sm text-tradeflow-status-warning-text">
            <p className="font-medium">Refund unavailable</p>
            <p className="mt-1 text-[var(--tf-text-primary)]">
              This order has an open payment dispute. Refunding a disputed
              charge can lead to double loss — wait until the dispute is closed,
              then refund from the order page if needed.
            </p>
          </div>
        )}

        {canRefund && (
          <form
            className="space-y-3"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void run("refund", async () => {
                const amountPence = poundsToPence(refundAmount);
                if (amountPence === null || amountPence <= 0) {
                  throw new Error("Enter an amount greater than 0");
                }
                await postAction(`/api/orders/${orderId}/refund`, {
                  amountPence,
                  reason: refundReason.trim() || undefined,
                });
                setSuccess(
                  "Refund submitted. Status will update when Stripe confirms.",
                );
              });
            }}
          >
            <p className="text-sm font-medium">Issue refund</p>
            <p className="text-xs text-[var(--tf-text-secondary)]">
              Jelillow&apos;s fee is returned on refunds (in proportion for
              partial refunds). The buyer receives the refund amount you enter.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="refund-amount">Amount (£)</Label>
                <Input
                  id="refund-amount"
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  max={remainingPounds}
                  step="0.01"
                  value={refundAmount}
                  onChange={(event) => setRefundAmount(event.target.value)}
                  disabled={pending !== null}
                  required
                />
                <p className="text-xs text-[var(--tf-text-secondary)]">
                  Refundable: {formatPence(remainingPence)}
                </p>
                {refundOverCap && (
                  <p className="text-xs text-tradeflow-status-danger-text">
                    Amount is over the refundable total.
                  </p>
                )}
              </div>
              <div className="space-y-1">
                <Label htmlFor="refund-reason">Reason</Label>
                <Input
                  id="refund-reason"
                  value={refundReason}
                  onChange={(event) => setRefundReason(event.target.value)}
                  placeholder="Optional"
                  disabled={pending !== null}
                />
              </div>
            </div>
            <Button
              type="submit"
              variant="destructive"
              className={BTN_DANGER}
              disabled={pending !== null}
            >
              {pending === "refund" ? "Submitting…" : "Issue Refund"}
            </Button>
          </form>
        )}

        {error && (
          <p className="rounded-lg border border-tradeflow-status-danger-border bg-tradeflow-status-danger px-3 py-2 text-sm text-tradeflow-status-danger-text">
            {error}
          </p>
        )}
        {success && !error && (
          <p className="rounded-lg border border-tradeflow-status-success-border bg-tradeflow-status-success px-3 py-2 text-sm text-tradeflow-status-success-text">
            {success}
          </p>
        )}
      </div>
    </section>
  );
}
