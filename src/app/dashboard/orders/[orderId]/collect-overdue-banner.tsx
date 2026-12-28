"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { formatCollectBy } from "@/lib/orders/collect-window";
import { formatPence } from "@/lib/orders/display";

export function CollectOverdueBanner({
  orderId,
  collectBy,
  amountPence,
  lang,
}: {
  orderId: string;
  collectBy: string;
  amountPence: number;
  lang: "en" | "fr";
}) {
  const router = useRouter();
  const [extendArmed, setExtendArmed] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [pending, setPending] = useState<"extend" | "cancel" | "collect" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const date = formatCollectBy(collectBy, lang);
  const amount = formatPence(amountPence);

  async function post(path: string) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const json = (await response.json().catch(() => ({}))) as {
      error?: string;
      ok?: boolean;
    };
    if (!response.ok || json.ok === false) {
      throw new Error(json.error?.trim() || `Request failed (${response.status})`);
    }
  }

  async function run(
    kind: "extend" | "cancel" | "collect",
    path: string,
  ) {
    setPending(kind);
    setError(null);
    try {
      await post(path);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(null);
      setExtendArmed(false);
      setCancelArmed(false);
    }
  }

  return (
    <div
      className="rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-3 text-sm text-tradeflow-status-warning-text"
      data-tf-collect-overdue
    >
      <p className="font-medium">
        {t("collect.not_collected_by", lang, { date })}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending !== null}
          data-tf-extend-collect-by
          onClick={() => {
            if (!extendArmed) {
              setExtendArmed(true);
              setCancelArmed(false);
              return;
            }
            void run("extend", `/api/orders/${orderId}/extend-collect-by`);
          }}
        >
          {extendArmed
            ? t("collect.extend_confirm", lang)
            : t("collect.extend", lang)}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending !== null}
          data-tf-cancel-uncollected
          onClick={() => {
            if (!cancelArmed) {
              setCancelArmed(true);
              setExtendArmed(false);
              return;
            }
            void run("cancel", `/api/orders/${orderId}/cancel-uncollected`);
          }}
        >
          {cancelArmed
            ? t("collect.cancel_confirm", lang, { amount })
            : t("collect.cancel_refund", lang)}
        </Button>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto px-0 text-xs"
          disabled={pending !== null}
          data-tf-collect-button
          onClick={() => {
            void run("collect", `/api/orders/${orderId}/collect`);
          }}
        >
          {pending === "collect"
            ? lang === "fr"
              ? "Mise à jour…"
              : "Updating…"
            : lang === "fr"
              ? "Marquer comme retiré"
              : "Mark as collected"}
        </Button>
      </div>
      {error ? (
        <p className="mt-2 text-xs text-tradeflow-status-danger-text">{error}</p>
      ) : null}
    </div>
  );
}
