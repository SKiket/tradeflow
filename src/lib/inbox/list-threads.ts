import type { SupabaseClient } from "@supabase/supabase-js";

import { isAiPaused } from "@/lib/inbox/ai-pause";
import {
  resolveThreadStatus,
  type InboxThreadStatus,
} from "@/lib/inbox/status";
import { unwrapRelation } from "@/lib/orders/display";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  clampListPage,
  pageWindow,
  parseListPage,
  slicePage,
} from "@/lib/pagination";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export type InboxThreadSummary = {
  threadId: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  lastMessagePreview: string;
  lastMessageAt: string;
  lastDirection: string;
  status: InboxThreadStatus;
  aiPaused: boolean;
  aiPausedUntil: string | null;
};

export const INBOX_PAGE_SIZE = 30;

export type InboxThreadsPage = {
  threads: InboxThreadSummary[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  from: number;
  to: number;
};

const PLACED_STATUSES = new Set<string>([
  ORDER_STATUS.PENDING_CONFIRMATION,
  ORDER_STATUS.AWAITING_PAYMENT,
  ORDER_STATUS.PAID,
  ORDER_STATUS.DISPATCHED,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.RETURN_REQUESTED,
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURN_DECLINED,
  ORDER_STATUS.RETURNED,
  ORDER_STATUS.REFUND_PENDING,
  ORDER_STATUS.PARTIALLY_REFUNDED,
  ORDER_STATUS.REFUNDED,
]);

function previewText(value: string | null, sourceKind?: string | null): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (sourceKind === "voice_note") {
    if (!text) return "Voice note";
    const body = text.length > 100 ? `${text.slice(0, 97)}…` : text;
    return `Voice note: ${body}`;
  }
  if (!text) return "(no text)";
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/**
 * Group the seller's messages into conversation threads, newest activity first.
 * Pages past the PostgREST 1000-row cap so older threads are not dropped.
 */
export async function listInboxThreads(
  supabase: SupabaseClient,
  businessId: string,
): Promise<InboxThreadSummary[]> {
  const { rows, error } = await fetchAllRows<Record<string, unknown>>(
    (from, to) =>
      supabase
        .from("messages")
        .select(
          "id, thread_id, customer_id, direction, normalised_text, source_kind, ai_parse_result, created_at, customers(phone_e164, name, ai_paused_until)",
        )
        .eq("business_id", businessId)
        .not("thread_id", "is", null)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
  );

  if (error) throw new Error(error);

  const byThread = new Map<
    string,
    {
      threadId: string;
      customerId: string | null;
      customerName: string | null;
      customerPhone: string | null;
      lastMessagePreview: string;
      lastMessageAt: string;
      lastDirection: string;
      lastInboundParse: unknown;
      aiPausedUntil: string | null;
    }
  >();

  for (const row of rows) {
    const threadId = row.thread_id as string | null;
    if (!threadId) continue;
    const customer = unwrapRelation(
      row.customers as
        | {
            phone_e164: string;
            name: string | null;
            ai_paused_until: string | null;
          }
        | {
            phone_e164: string;
            name: string | null;
            ai_paused_until: string | null;
          }[]
        | null,
    );

    const existing = byThread.get(threadId);
    if (!existing) {
      byThread.set(threadId, {
        threadId,
        customerId: (row.customer_id as string | null) ?? null,
        customerName: customer?.name ?? null,
        customerPhone: customer?.phone_e164 ?? null,
        lastMessagePreview: previewText(
          row.normalised_text as string | null,
          row.source_kind as string | null,
        ),
        lastMessageAt: row.created_at as string,
        lastDirection: row.direction as string,
        lastInboundParse:
          row.direction === "inbound" ? row.ai_parse_result : null,
        aiPausedUntil: customer?.ai_paused_until ?? null,
      });
      continue;
    }

    if (existing.lastInboundParse == null && row.direction === "inbound") {
      existing.lastInboundParse = row.ai_parse_result;
    }
    if (!existing.customerPhone && customer?.phone_e164) {
      existing.customerPhone = customer.phone_e164;
      existing.customerName = customer.name ?? existing.customerName;
    }
    if (!existing.aiPausedUntil && customer?.ai_paused_until) {
      existing.aiPausedUntil = customer.ai_paused_until;
    }
  }

  const placed = new Set<string>();
  const { rows: orders, error: orderError } = await fetchAllRows<{
    thread_id: string | null;
    status: string | null;
  }>((from, to) =>
    supabase
      .from("orders")
      .select("thread_id, status")
      .eq("business_id", businessId)
      .not("thread_id", "is", null)
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (orderError) throw new Error(orderError);
  for (const order of orders) {
    const threadId = order.thread_id;
    if (!threadId) continue;
    if (PLACED_STATUSES.has(order.status ?? "")) {
      placed.add(threadId);
    }
  }

  return [...byThread.values()]
    .map((thread) => {
      const aiPaused = isAiPaused(thread.aiPausedUntil);
      return {
        threadId: thread.threadId,
        customerId: thread.customerId,
        customerName: thread.customerName,
        customerPhone: thread.customerPhone,
        lastMessagePreview: thread.lastMessagePreview,
        lastMessageAt: thread.lastMessageAt,
        lastDirection: thread.lastDirection,
        aiPaused,
        aiPausedUntil: aiPaused ? thread.aiPausedUntil : null,
        status: resolveThreadStatus({
          lastInboundParse: thread.lastInboundParse,
          lastDirection: thread.lastDirection,
          hasPlacedOrder: placed.has(thread.threadId),
          aiPaused,
        }),
      };
    })
    .sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1));
}

export async function listInboxThreadsPage(
  supabase: SupabaseClient,
  businessId: string,
  pageRaw?: string | null,
): Promise<InboxThreadsPage> {
  const all = await listInboxThreads(supabase, businessId);
  const total = all.length;
  const pageSize = INBOX_PAGE_SIZE;
  const page = clampListPage(parseListPage(pageRaw), total, pageSize);
  const pageCount = Math.max(1, Math.ceil(total / pageSize) || 1);
  const { from, to } = pageWindow(page, pageSize, total);
  return {
    threads: slicePage(all, page, pageSize),
    total,
    page,
    pageSize,
    pageCount,
    from,
    to,
  };
}
