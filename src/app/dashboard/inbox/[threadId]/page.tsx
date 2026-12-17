import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { formatDateTime, unwrapRelation } from "@/lib/orders/display";
import { cn } from "@/lib/utils";
import { isAiPaused, isAiPausedSkip } from "@/lib/inbox/ai-pause";
import { isInServiceWindow } from "@/lib/channels/service-window";

import { requireSeller } from "../../require-seller";
import { ThreadAiPauseBanner, ThreadReplyForm } from "./thread-reply";

interface ThreadPageProps {
  params: Promise<{ threadId: string }>;
}

function formatParse(parse: unknown): {
  intent: string | null;
  confidence: string | null;
  needsClarification: boolean;
  escalateToSeller: boolean;
  clarification: string | null;
  items: Array<{
    query: string;
    variant: string | null;
    quantity: number;
    matchConfidence: number;
    matched: boolean;
  }>;
} | null {
  if (!parse || typeof parse !== "object") return null;
  const row = parse as Record<string, unknown>;
  const intent = typeof row.intent === "string" ? row.intent : null;
  const confidence =
    typeof row.confidence === "number"
      ? `${Math.round(row.confidence * 100)}%`
      : null;
  const itemsRaw = Array.isArray(row.items) ? row.items : [];
  return {
    intent,
    confidence,
    needsClarification: row.needs_clarification === true,
    escalateToSeller: row.escalate_to_seller === true,
    clarification:
      typeof row.clarification_message === "string"
        ? row.clarification_message
        : null,
    items: itemsRaw.map((item) => {
      const line = (item ?? {}) as Record<string, unknown>;
      return {
        query: typeof line.product_query === "string" ? line.product_query : "",
        variant:
          typeof line.variant_query === "string" ? line.variant_query : null,
        quantity: typeof line.quantity === "number" ? line.quantity : 1,
        matchConfidence:
          typeof line.match_confidence === "number" ? line.match_confidence : 0,
        matched: Boolean(line.matched_product_id),
      };
    }),
  };
}

export default async function InboxThreadPage({ params }: ThreadPageProps) {
  const { threadId } = await params;
  const { supabase, businessId } = await requireSeller();

  const { data: messages, error } = await supabase
    .from("messages")
    .select(
      "id, direction, normalised_text, source_kind, ai_parse_result, created_at, customer_id, delivery_status, delivery_error_text, customers(phone_e164, name, preferred_language, last_customer_message_at, ai_paused_until)",
    )
    .eq("thread_id", threadId)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .order("created_at", { ascending: true });

  if (error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Conversation</h1>
        <p className="text-sm text-tradeflow-status-danger-text">
          Couldn&apos;t load this thread. {error.message}
        </p>
      </div>
    );
  }

  if (!messages?.length) notFound();

  const inboundIds = messages
    .filter((m) => m.direction === "inbound")
    .map((m) => m.id as string);
  const replayByInbound = new Map<
    string,
    { status: string; cancel_reason: string | null; last_error: string | null }
  >();
  if (inboundIds.length) {
    const { data: replays } = await supabase
      .from("pending_replays")
      .select("inbound_message_id, status, cancel_reason, last_error")
      .in("inbound_message_id", inboundIds);
    for (const row of replays ?? []) {
      replayByInbound.set(row.inbound_message_id as string, {
        status: row.status as string,
        cancel_reason: (row.cancel_reason as string | null) ?? null,
        last_error: (row.last_error as string | null) ?? null,
      });
    }
  }

  const firstCustomer = unwrapRelation(
    messages.find((row) => row.customers)?.customers as
      | {
          phone_e164: string;
          name: string | null;
          preferred_language: string | null;
          last_customer_message_at: string | null;
          ai_paused_until: string | null;
        }
      | {
          phone_e164: string;
          name: string | null;
          preferred_language: string | null;
          last_customer_message_at: string | null;
          ai_paused_until: string | null;
        }[]
      | null,
  );

  const pausedUntil = firstCustomer?.ai_paused_until ?? null;
  const paused = isAiPaused(pausedUntil);
  const inServiceWindow = isInServiceWindow({
    last_customer_message_at: firstCustomer?.last_customer_message_at ?? null,
  });

  const customerId =
    (messages.find((row) => row.customer_id)?.customer_id as string | null) ??
    null;

  const customerLanguage =
    (firstCustomer?.preferred_language as string | null) ?? null;

  let sellerNeeded = paused;
  for (const row of messages) {
    const parse = formatParse(row.ai_parse_result);
    if (parse?.escalateToSeller) sellerNeeded = true;
    if (isAiPausedSkip(row.ai_parse_result)) sellerNeeded = true;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 text-[var(--tf-text-primary)]">
      <div>
        <Link
          href="/dashboard/inbox"
          className="inline-flex items-center gap-1 text-sm text-[var(--tf-text-secondary)] hover:text-[var(--tf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
        >
          <ArrowLeft className="size-4" />
          Back to inbox
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">
          {firstCustomer?.name || firstCustomer?.phone_e164 || "Conversation"}
        </h1>
        {firstCustomer?.name && firstCustomer.phone_e164 ? (
          <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
            {firstCustomer.phone_e164}
          </p>
        ) : null}
        {customerId ? (
          <p className="mt-2">
            <Link
              href={`/dashboard/customers/${customerId}`}
              className="text-sm font-medium text-[var(--copalla-navy)] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
            >
              View customer profile
            </Link>
          </p>
        ) : null}
      </div>

      {paused && pausedUntil ? (
        <ThreadAiPauseBanner threadId={threadId} pausedUntil={pausedUntil} />
      ) : null}

      <ol className="space-y-3">
        {messages.map((row) => {
          const inbound = row.direction === "inbound";
          const parse = formatParse(row.ai_parse_result);
          const replay = inbound
            ? replayByInbound.get(row.id as string)
            : undefined;
          return (
            <li
              key={row.id as string}
              className={cn("flex", inbound ? "justify-start" : "justify-end")}
            >
              <div
                className={cn(
                  "max-w-[85%] space-y-2 rounded-xl border border-[var(--tf-border)] px-4 py-3",
                  inbound
                    ? "bg-[var(--tf-bg-surface)]"
                    : "bg-[var(--tf-bg-page)]",
                )}
              >
                <div className="flex items-center justify-between gap-3 text-xs text-[var(--tf-text-secondary)]">
                  <span className="font-medium">
                    {inbound ? "Buyer" : "Shop"}
                  </span>
                  <time>{formatDateTime(row.created_at as string)}</time>
                </div>
                {replay?.status === "pending" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-warning-text">
                    Waiting to retry
                    {replay.last_error ? `: ${replay.last_error}` : ""}
                  </p>
                ) : null}
                {replay?.status === "superseded" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-warning-text">
                    Replay cancelled
                    {replay.cancel_reason
                      ? `: ${replay.cancel_reason}`
                      : ""}
                  </p>
                ) : null}
                {replay?.status === "expired" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-danger-text">
                    Replay expired
                    {replay.cancel_reason
                      ? `: ${replay.cancel_reason}`
                      : ""}
                  </p>
                ) : null}
                {row.source_kind === "voice_note" ? (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-[var(--tf-text-secondary)]">
                      Voice note
                    </p>
                    <p className="whitespace-pre-wrap text-sm">
                      {(row.normalised_text as string | null)?.trim() ||
                        "(no transcript)"}
                    </p>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap text-sm">
                    {(row.normalised_text as string | null)?.trim() || "(no text)"}
                  </p>
                )}
                {!inbound && row.delivery_status === "failed" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-danger-text">
                    Not delivered
                    {(row.delivery_error_text as string | null)?.trim()
                      ? `: ${(row.delivery_error_text as string).trim()}`
                      : ""}
                  </p>
                ) : null}
                {!inbound && row.delivery_status === "superseded" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-warning-text">
                    Superseded
                    {(row.delivery_error_text as string | null)?.trim()
                      ? `: ${(row.delivery_error_text as string).trim()}`
                      : " — not sent (stale)"}
                  </p>
                ) : null}
                {!inbound && row.delivery_status === "expired" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-danger-text">
                    Expired
                    {(row.delivery_error_text as string | null)?.trim()
                      ? `: ${(row.delivery_error_text as string).trim()}`
                      : " — retry window closed"}
                  </p>
                ) : null}
                {!inbound && row.delivery_status === "failed_processing" ? (
                  <p className="text-xs font-semibold text-tradeflow-status-danger-text">
                    Processing failed
                    {(row.delivery_error_text as string | null)?.trim()
                      ? `: ${(row.delivery_error_text as string).trim()}`
                      : ""}
                  </p>
                ) : null}
                {!inbound && row.delivery_status === "simulated" ? (
                  <p className="text-xs font-medium text-[var(--tf-text-muted)]">
                    Simulated (test number)
                  </p>
                ) : null}
                {isAiPausedSkip(row.ai_parse_result) ? (
                  <p className="text-xs font-medium text-tradeflow-status-warning-text">
                    Needs seller reply — AI paused
                  </p>
                ) : parse && (parse.intent || parse.confidence) ? (
                  <div className="rounded-lg border border-tradeflow-status-info-border bg-tradeflow-status-info px-3 py-2 text-xs text-tradeflow-status-info-text">
                    <p className="font-medium">
                      Assistant classification
                    </p>
                    <p className="mt-1 text-[var(--tf-text-secondary)]">
                      {parse.intent ? `Intent: ${parse.intent}` : "Intent unknown"}
                      {parse.confidence ? ` · Confidence: ${parse.confidence}` : ""}
                      {parse.needsClarification ? " · Needs clarification" : ""}
                      {parse.escalateToSeller ? " · Escalated to seller" : ""}
                    </p>
                    {parse.items.length > 0 ? (
                      <ul className="mt-2 space-y-1 text-[var(--tf-text-secondary)]">
                        {parse.items.map((item, index) => (
                          <li key={`${item.query}-${index}`}>
                            {item.quantity}× {item.query}
                            {item.variant ? ` (${item.variant})` : ""}
                            {item.matched
                              ? ` · matched (${Math.round(item.matchConfidence * 100)}%)`
                              : " · unmatched"}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {parse.clarification ? (
                      <p className="mt-2 text-[var(--tf-text-secondary)]">
                        Clarification: {parse.clarification}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      <ThreadReplyForm
        threadId={threadId}
        inServiceWindow={inServiceWindow}
        customerLanguage={customerLanguage}
        sellerNeeded={sellerNeeded}
        uiLang={customerLanguage}
      />
    </div>
  );
}
