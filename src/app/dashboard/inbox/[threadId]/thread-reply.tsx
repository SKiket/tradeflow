"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { AssistedTextbox } from "@/components/assisted-textbox/assisted-textbox";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/orders/display";

const OUTSIDE_WINDOW_MESSAGE =
  "This may not deliver: the customer hasn't messaged in the last 24 hours and free-form replies can fail outside that window";

const BTN_PRIMARY =
  "bg-[var(--copalla-navy)] text-[var(--copalla-white)] hover:bg-[var(--copalla-navy-deep)] focus-visible:border-[var(--copalla-navy)] focus-visible:ring-[var(--copalla-mint)]";
const BTN_SECONDARY =
  "border-[var(--tf-border)] bg-[var(--tf-bg-surface)] text-[var(--copalla-navy)] hover:bg-[var(--tf-bg-page)] hover:text-[var(--copalla-navy)] focus-visible:ring-[var(--copalla-mint)]";

function apiErrorMessage(json: unknown, status: number): string {
  if (json && typeof json === "object" && "error" in json) {
    const error = (json as { error: unknown }).error;
    if (typeof error === "string" && error.trim()) return error;
  }
  return `Request failed (${status})`;
}

export function ThreadReplyForm({
  threadId,
  inServiceWindow,
  customerLanguage,
  sellerNeeded,
  uiLang,
}: {
  threadId: string;
  inServiceWindow: boolean;
  customerLanguage: string | null;
  sellerNeeded: boolean;
  uiLang?: string | null;
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [windowWarning, setWindowWarning] = useState(!inServiceWindow);
  const [placeholdersBlock, setPlaceholdersBlock] = useState(false);

  async function send(acknowledgeOutsideWindow: boolean) {
    setError(null);
    setPending(true);
    try {
      const response = await fetch(`/api/inbox/${threadId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          acknowledgeOutsideWindow,
        }),
      });
      const json = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (response.status === 409 && json.code === "OUTSIDE_SERVICE_WINDOW") {
        setWindowWarning(true);
        return;
      }
      if (!response.ok || json.ok === false) {
        throw new Error(apiErrorMessage(json, response.status));
      }
      setText("");
      setPlaceholdersBlock(false);
      setWindowWarning(!inServiceWindow);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || pending || placeholdersBlock) return;
    void send(windowWarning);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4 text-[var(--tf-text-primary)]"
    >
      <label htmlFor="inbox-reply" className="text-sm font-medium">
        Reply
      </label>
      <AssistedTextbox
        id="inbox-reply"
        contextType="inbox"
        customerLanguage={customerLanguage}
        uiLang={uiLang ?? customerLanguage}
        sellerNeeded={sellerNeeded}
        value={text}
        onChange={setText}
        assistUrl={`/api/inbox/${threadId}/assist`}
        rows={3}
        placeholder="Write a WhatsApp reply…"
        disabled={pending}
        onBlockSendChange={setPlaceholdersBlock}
      />
      {windowWarning ? (
        <p className="rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text">
          {OUTSIDE_WINDOW_MESSAGE}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-tradeflow-status-danger-text">{error}</p>
      ) : null}
      <Button
        type="submit"
        className={BTN_PRIMARY}
        disabled={pending || !text.trim() || placeholdersBlock}
        data-tf-inbox-send
      >
        {pending
          ? "Sending…"
          : windowWarning
            ? "Send anyway"
            : "Send"}
      </Button>
    </form>
  );
}

export function ThreadAiPauseBanner({
  threadId,
  pausedUntil,
}: {
  threadId: string;
  pausedUntil: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resume() {
    setError(null);
    setPending(true);
    try {
      const response = await fetch(`/api/inbox/${threadId}/resume-ai`, {
        method: "POST",
      });
      const json = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!response.ok || json.ok === false) {
        throw new Error(apiErrorMessage(json, response.status));
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-tradeflow-status-info-border bg-tradeflow-status-info px-4 py-3 text-tradeflow-status-info-text">
      <p className="text-sm">
        AI replies paused until {formatDateTime(pausedUntil)} — you&apos;re
        handling this conversation.
      </p>
      <div className="flex items-center gap-2">
        {error ? (
          <p className="text-sm text-tradeflow-status-danger-text">{error}</p>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={BTN_SECONDARY}
          disabled={pending}
          onClick={() => void resume()}
        >
          {pending ? "Resuming…" : "Resume AI for this thread"}
        </Button>
      </div>
    </div>
  );
}
