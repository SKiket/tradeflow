"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import { formatDateTime } from "@/lib/orders/display";

const AGREED_MAX = 300;

export function CollectProposalCard({
  orderId,
  threadId,
  text,
  proposedAt,
  confirmed,
  lang,
}: {
  orderId: string;
  threadId: string | null;
  text: string;
  proposedAt: string | null;
  confirmed: boolean;
  lang: "en" | "fr";
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(text.slice(0, AGREED_MAX));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [buyerMissed, setBuyerMissed] = useState(false);

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/orders/${orderId}/confirm-collect-time`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: draft }),
        },
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
        ok?: boolean;
        buyerMessaged?: boolean;
      };
      if (!response.ok || json.ok === false) {
        throw new Error(
          json.error?.trim() || `Request failed (${response.status})`,
        );
      }
      if (json.buyerMessaged === false) setBuyerMissed(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="rounded-lg border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-3 text-sm"
      data-tf-collect-proposal
    >
      {confirmed ? (
        <p className="font-medium text-[var(--tf-text-primary)]">
          {t("collect.proposal_confirmed", lang, { text })}
        </p>
      ) : (
        <>
          <p className="font-medium text-[var(--tf-text-primary)]">
            {t("collect.proposal_suggests", lang, { text })}
          </p>
          {proposedAt ? (
            <p className="mt-1 text-xs text-[var(--tf-text-secondary)]">
              {formatDateTime(proposedAt)}
            </p>
          ) : null}
          <div className="mt-3 space-y-2">
            <Input
              value={draft}
              maxLength={AGREED_MAX}
              disabled={pending}
              data-tf-collect-agreed-text
              onChange={(event) => setDraft(event.target.value.slice(0, AGREED_MAX))}
            />
            <p className="text-xs text-[var(--tf-text-secondary)]">
              {t("collect.proposal_edit_help", lang)}
            </p>
            <Button
              type="button"
              disabled={pending || !draft.trim()}
              data-tf-confirm-collect-time
              onClick={() => {
                void confirm();
              }}
            >
              {t("collect.proposal_confirm", lang)}
            </Button>
          </div>
          {threadId ? (
            <p className="mt-2 text-xs text-[var(--tf-text-secondary)]">
              <Link
                href={`/dashboard/inbox/${threadId}`}
                className="text-[var(--copalla-teal)] underline-offset-4 hover:underline"
              >
                {t("collect.proposal_inbox", lang)}
              </Link>
            </p>
          ) : (
            <p className="mt-2 text-xs text-[var(--tf-text-secondary)]">
              {t("collect.proposal_inbox", lang)}
            </p>
          )}
        </>
      )}
      {buyerMissed ? (
        <p className="mt-2 text-xs text-tradeflow-status-warning-text">
          {t("collect.proposal_buyer_missed", lang)}
        </p>
      ) : null}
      {error ? (
        <p className="mt-2 text-xs text-tradeflow-status-danger-text">{error}</p>
      ) : null}
    </div>
  );
}

export function CollectAgreeCard({
  orderId,
  lang,
}: {
  orderId: string;
  lang: "en" | "fr";
}) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [buyerMissed, setBuyerMissed] = useState(false);

  async function send() {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/orders/${orderId}/confirm-collect-time`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: draft }),
        },
      );
      const json = (await response.json().catch(() => ({}))) as {
        error?: string;
        ok?: boolean;
        buyerMessaged?: boolean;
      };
      if (!response.ok || json.ok === false) {
        throw new Error(
          json.error?.trim() || `Request failed (${response.status})`,
        );
      }
      if (json.buyerMessaged === false) setBuyerMissed(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="rounded-lg border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-3 py-3 text-sm"
      data-tf-collect-agree
    >
      <p className="font-medium text-[var(--tf-text-primary)]">
        {t("collect.agree_box", lang)}
      </p>
      <div className="mt-2 space-y-2">
        <Input
          value={draft}
          maxLength={AGREED_MAX}
          disabled={pending}
          data-tf-collect-agree-text
          onChange={(event) => setDraft(event.target.value.slice(0, AGREED_MAX))}
        />
        <Button
          type="button"
          disabled={pending || !draft.trim()}
          data-tf-agree-collect
          onClick={() => {
            void send();
          }}
        >
          {t("collect.agree_send", lang)}
        </Button>
      </div>
      {buyerMissed ? (
        <p className="mt-2 text-xs text-tradeflow-status-warning-text">
          {t("collect.proposal_buyer_missed_inbox", lang)}
        </p>
      ) : null}
      {error ? (
        <p className="mt-2 text-xs text-tradeflow-status-danger-text">{error}</p>
      ) : null}
    </div>
  );
}
