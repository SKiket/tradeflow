/**
 * Stale PENDING_CONFIRMATION drafts: after 2 hours, a new order message
 * must not silently mix into the old draft. Ask ADD vs NEW instead.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { OrderParseResult } from "@/lib/ai/tasks/order-parse";
import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { t } from "@/lib/i18n";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  createDraftOrderFromParse,
  formatDraftItemLines,
  formatDraftPence,
  resolveConfirmableDraftLines,
} from "@/lib/orders/create-draft-order";
import { unwrapRelation } from "@/lib/orders/display";
import { loadShopDeliverySettings } from "@/lib/orders/delivery-choice-reply";
import {
  detectDeliveryChoiceReply,
  isMissingColumnError,
  offersDeliveryChoice,
} from "@/lib/orders/delivery-options";
import {
  isAffirmativeReply,
  isNegativeReply,
} from "@/lib/orders/detect-reply";
import { ORDER_STATUS } from "@/lib/orders/status";

export const STALE_DRAFT_AFTER_HOURS = 2;
export const DRAFT_EXPIRES_AFTER_HOURS = 24;
const LAST_TIME_WINDOW_DAYS = 7;

const STALE_MS = STALE_DRAFT_AFTER_HOURS * 60 * 60 * 1000;

export function isDraftStale(
  updatedAt: string | Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!updatedAt) return false;
  const then =
    updatedAt instanceof Date ? updatedAt.getTime() : Date.parse(String(updatedAt));
  if (!Number.isFinite(then)) return false;
  return now.getTime() - then >= STALE_MS;
}

export type StaleDraftChoice = "add" | "new";

export function parseStaleDraftChoice(
  text: string,
): StaleDraftChoice | null {
  const normalised = text
    .trim()
    .toLowerCase()
    .replace(/^[\s.,!?]+|[\s.,!?]+$/g, "")
    .replace(/\s+/g, " ");
  if (normalised === "add" || normalised === "ajouter") return "add";
  if (normalised === "new" || normalised === "nouvelle") return "new";
  return null;
}

export async function clearStaleDraftFields(
  supabase: SupabaseClient,
  orderId: string,
): Promise<void> {
  const { error } = await supabase
    .from("orders")
    .update({ stale_prompt_at: null, stale_prompt_parse: null })
    .eq("id", orderId);
  if (error && !isMissingStaleColumn(error.message)) {
    console.error("[draft-lifecycle] failed to clear stale prompt fields", {
      orderId,
      error: error.message,
    });
  }
}

function isMissingStaleColumn(message: string | undefined): boolean {
  return (
    isMissingColumnError(message, "stale_prompt_at") ||
    isMissingColumnError(message, "stale_prompt_parse")
  );
}

function isMissingExpiryColumn(message: string | undefined): boolean {
  return (
    isMissingColumnError(message, "draft_expired_at") ||
    isMissingColumnError(message, "draft_last_time_shown_at")
  );
}

type DraftLifecycleRow = {
  id: string;
  order_ref: string;
  total_pence: number;
  created_at: string;
  updated_at: string;
  stale_prompt_at: string | null;
  stale_prompt_parse: unknown;
};

async function loadDraftLifecycle(
  supabase: SupabaseClient,
  businessId: string,
  threadId: string,
): Promise<DraftLifecycleRow | "missing_columns" | null> {
  const { data, error } = await supabase
    .from("orders")
    .select(
      "id, order_ref, total_pence, created_at, updated_at, stale_prompt_at, stale_prompt_parse",
    )
    .eq("business_id", businessId)
    .eq("thread_id", threadId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    if (isMissingStaleColumn(error.message)) return "missing_columns";
    throw new Error(`Draft lifecycle lookup failed: ${error.message}`);
  }
  if (!data) return null;
  return {
    id: data.id as string,
    order_ref: data.order_ref as string,
    total_pence: (data.total_pence as number) ?? 0,
    created_at: data.created_at as string,
    updated_at: data.updated_at as string,
    stale_prompt_at: (data.stale_prompt_at as string | null) ?? null,
    stale_prompt_parse: data.stale_prompt_parse ?? null,
  };
}

function coerceStoredParse(value: unknown): OrderParseResult | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<OrderParseResult>;
  if (row.intent !== "order" || !Array.isArray(row.items) || !row.items.length) {
    return null;
  }
  return {
    intent: "order",
    confidence: typeof row.confidence === "number" ? row.confidence : 1,
    items: row.items,
    needs_clarification: Boolean(row.needs_clarification),
    clarification_message: row.clarification_message ?? null,
    language: typeof row.language === "string" ? row.language : "en",
  };
}

export function draftWeekdayName(iso: string, lang: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const locale = lang === "fr" ? "fr-GB" : "en-GB";
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    timeZone: "Europe/London",
  }).format(date);
}

async function loadDraftItemLines(
  supabase: SupabaseClient,
  orderId: string,
): Promise<
  Array<{
    productId: string;
    variantId: string;
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPricePence: number;
  }>
> {
  const { data, error } = await supabase
    .from("order_items")
    .select(
      "quantity, unit_price_pence, product_variant_id, product_variants(id, label, product_id, products(id, name))",
    )
    .eq("order_id", orderId);
  if (error) {
    throw new Error(`Draft items lookup failed: ${error.message}`);
  }
  return (data ?? []).map((row) => {
    const variant = unwrapRelation(
      row.product_variants as
        | {
            id: string;
            label: string | null;
            product_id: string;
            products: { id: string; name: string } | { id: string; name: string }[] | null;
          }
        | Array<{
            id: string;
            label: string | null;
            product_id: string;
            products: { id: string; name: string } | { id: string; name: string }[] | null;
          }>
        | null,
    );
    const product = unwrapRelation(variant?.products ?? null);
    return {
      productId: (product?.id ?? variant?.product_id ?? "") as string,
      variantId: row.product_variant_id as string,
      productName: product?.name ?? "Item",
      variantLabel: variant?.label ?? null,
      quantity: row.quantity as number,
      unitPricePence: row.unit_price_pence as number,
    };
  });
}

async function isClearDraftControlReply(params: {
  supabase: SupabaseClient;
  businessId: string;
  messageText: string;
}): Promise<boolean> {
  const text = params.messageText.trim();
  if (isAffirmativeReply(text) || isNegativeReply(text)) return true;
  const settings = await loadShopDeliverySettings(
    params.supabase,
    params.businessId,
  );
  if (!offersDeliveryChoice(settings)) return false;
  return Boolean(detectDeliveryChoiceReply(text, settings));
}

async function sendStaleRecap(params: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  draft: DraftLifecycleRow;
  parseResult: OrderParseResult;
}): Promise<{ sent: boolean; message: string; outboundMessageId: string }> {
  const lang = await getCustomerPreferredLanguage(
    params.supabase,
    params.customerId,
  );
  const oldLines = await loadDraftItemLines(params.supabase, params.draft.id);
  const newLines = await resolveConfirmableDraftLines(
    params.supabase,
    params.businessId,
    params.parseResult,
    lang,
  );
  if (!newLines.ok) {
    return { sent: false, message: "", outboundMessageId: "" };
  }
  const goodsPence = oldLines.reduce(
    (sum, line) => sum + line.unitPricePence * line.quantity,
    0,
  );
  const message = t("draft.stale_recap", lang, {
    day: draftWeekdayName(params.draft.created_at, lang),
    old_items: formatDraftItemLines(oldLines),
    goods: formatDraftPence(goodsPence || params.draft.total_pence),
    new_items: formatDraftItemLines(newLines.lines),
  });
  try {
    const sent = await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: params.customerPhoneE164,
      text: message,
      threadId: params.threadId,
      customerId: params.customerId,
      supabase: params.supabase,
      audience: "buyer",
      scheduleOutboundRetry: false,
      templateLanguage: lang,
    });
    return {
      sent: true,
      message,
      outboundMessageId: sent.messageId,
    };
  } catch (error) {
    const err = error instanceof Error ? error.message : String(error);
    console.error("[draft-lifecycle] stale recap send failed — not saving prompt", {
      orderId: params.draft.id,
      error: err,
    });
    return { sent: false, message, outboundMessageId: "" };
  }
}

async function saveStalePrompt(
  supabase: SupabaseClient,
  orderId: string,
  parseResult: OrderParseResult,
): Promise<void> {
  const { error } = await supabase
    .from("orders")
    .update({
      stale_prompt_at: new Date().toISOString(),
      stale_prompt_parse: parseResult,
    })
    .eq("id", orderId);
  if (error) {
    console.error("[draft-lifecycle] stale prompt save failed after send", {
      orderId,
      error: error.message,
    });
  }
}

function mergedParseFromDraft(
  existing: Array<{
    productId: string;
    variantId: string;
    productName: string;
    variantLabel: string | null;
    quantity: number;
  }>,
  added: Array<{
    productId: string;
    variantId: string;
    productName: string;
    variantLabel: string | null;
    quantity: number;
    matchConfidence: number;
  }>,
  language: string,
): OrderParseResult {
  const byVariant = new Map<
    string,
    {
      productId: string;
      variantId: string;
      productName: string;
      variantLabel: string | null;
      quantity: number;
      matchConfidence: number;
    }
  >();
  for (const line of existing) {
    byVariant.set(line.variantId, {
      ...line,
      matchConfidence: 1,
    });
  }
  for (const line of added) {
    const prev = byVariant.get(line.variantId);
    if (prev) {
      prev.quantity += line.quantity;
    } else {
      byVariant.set(line.variantId, { ...line });
    }
  }
  return {
    intent: "order",
    confidence: 1,
    needs_clarification: false,
    clarification_message: null,
    language,
    items: [...byVariant.values()].map((line) => ({
      product_query: line.productName,
      variant_query: line.variantLabel,
      quantity: line.quantity,
      matched_product_id: line.productId,
      matched_variant_id: line.variantId,
      match_confidence: line.matchConfidence,
    })),
  };
}

async function quietCancelDraft(
  supabase: SupabaseClient,
  businessId: string,
  orderId: string,
): Promise<void> {
  await supabase
    .from("orders")
    .update({
      status: ORDER_STATUS.CANCELLED,
      stale_prompt_at: null,
      stale_prompt_parse: null,
    })
    .eq("id", orderId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION);

  await supabase.from("order_status_history").insert({
    order_id: orderId,
    business_id: businessId,
    from_status: ORDER_STATUS.PENDING_CONFIRMATION,
    to_status: ORDER_STATUS.CANCELLED,
  });
}

export async function tryHandleStaleDraftChoiceReply(params: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
}): Promise<
  | { handled: true; outcome: Record<string, unknown> }
  | { handled: false }
> {
  const draft = await loadDraftLifecycle(
    params.supabase,
    params.businessId,
    params.threadId,
  );
  if (!draft || draft === "missing_columns" || !draft.stale_prompt_at) {
    return { handled: false };
  }
  const choice = parseStaleDraftChoice(params.messageText);
  if (!choice) return { handled: false };

  const stored = coerceStoredParse(draft.stale_prompt_parse);
  if (!stored) {
    console.error("[draft-lifecycle] stale prompt missing stored parse", {
      orderId: draft.id,
    });
    return { handled: false };
  }

  if (choice === "add") {
    const lang = await getCustomerPreferredLanguage(
      params.supabase,
      params.customerId,
    );
    const existing = await loadDraftItemLines(params.supabase, draft.id);
    const added = await resolveConfirmableDraftLines(
      params.supabase,
      params.businessId,
      stored,
      lang,
    );
    if (!added.ok) {
      return { handled: false };
    }
    const merged = mergedParseFromDraft(existing, added.lines, stored.language);
    const outcome = await createDraftOrderFromParse({
      businessId: params.businessId,
      customerId: params.customerId,
      customerPhoneE164: params.customerPhoneE164,
      threadId: params.threadId,
      parseResult: merged,
      supabase: params.supabase,
    });
    if (
      (outcome.action === "draft_updated" || outcome.action === "draft_created") &&
      !outcome.sendError
    ) {
      await clearStaleDraftFields(params.supabase, draft.id);
    }
    return {
      handled: true,
      outcome: { replyAction: "stale_add", ...outcome },
    };
  }

  await quietCancelDraft(params.supabase, params.businessId, draft.id);
  const outcome = await createDraftOrderFromParse({
    businessId: params.businessId,
    customerId: params.customerId,
    customerPhoneE164: params.customerPhoneE164,
    threadId: params.threadId,
    parseResult: stored,
    supabase: params.supabase,
  });
  return {
    handled: true,
    outcome: { replyAction: "stale_new", cancelledOrderId: draft.id, ...outcome },
  };
}

export async function maybeHandleStaleDraftAfterParse(params: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
  parseResult: OrderParseResult;
}): Promise<
  | { handled: true; outcome: Record<string, unknown> }
  | { handled: false }
> {
  const draft = await loadDraftLifecycle(
    params.supabase,
    params.businessId,
    params.threadId,
  );
  if (!draft || draft === "missing_columns") return { handled: false };

  const parseIsOrder =
    params.parseResult.intent === "order" && params.parseResult.items.length > 0;

  if (draft.stale_prompt_at) {
    const parseToStore = parseIsOrder
      ? params.parseResult
      : coerceStoredParse(draft.stale_prompt_parse);
    if (!parseToStore) return { handled: false };
    const recap = await sendStaleRecap({
      ...params,
      draft,
      parseResult: parseToStore,
    });
    if (!recap.sent) {
      return {
        handled: true,
        outcome: {
          replyAction: "stale_recap_failed",
          orderId: draft.id,
        },
      };
    }
    await saveStalePrompt(params.supabase, draft.id, parseToStore);
    return {
      handled: true,
      outcome: {
        replyAction: "stale_recap",
        orderId: draft.id,
        outboundMessageId: recap.outboundMessageId,
        message: recap.message,
      },
    };
  }

  if (!isDraftStale(draft.updated_at)) return { handled: false };
  if (!parseIsOrder) return { handled: false };
  if (
    await isClearDraftControlReply({
      supabase: params.supabase,
      businessId: params.businessId,
      messageText: params.messageText,
    })
  ) {
    return { handled: false };
  }

  const recap = await sendStaleRecap({
    ...params,
    draft,
    parseResult: params.parseResult,
  });
  if (!recap.message && !recap.sent) {
    // Parse could not be confirmed into catalogue lines — keep today's path.
    return { handled: false };
  }
  if (!recap.sent) {
    return {
      handled: true,
      outcome: {
        replyAction: "stale_recap_failed",
        orderId: draft.id,
      },
    };
  }
  await saveStalePrompt(params.supabase, draft.id, params.parseResult);
  return {
    handled: true,
    outcome: {
      replyAction: "stale_recap",
      orderId: draft.id,
      outboundMessageId: recap.outboundMessageId,
      message: recap.message,
    },
  };
}

/**
 * Quietly cancel PENDING_CONFIRMATION drafts with no activity for 24h.
 * Sends nothing. Missing expiry columns → 0 (today's behaviour).
 */
export async function expireStaleDrafts(
  supabase: SupabaseClient,
  opts?: { businessId?: string; now?: Date },
): Promise<number> {
  const now = opts?.now ?? new Date();
  const cutoff = new Date(
    now.getTime() - DRAFT_EXPIRES_AFTER_HOURS * 60 * 60 * 1000,
  ).toISOString();

  let query = supabase
    .from("orders")
    .select("id, business_id, draft_expired_at")
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
    .is("deleted_at", null)
    .lt("updated_at", cutoff);
  if (opts?.businessId) {
    query = query.eq("business_id", opts.businessId);
  }
  const { data, error } = await query;
  if (error) {
    if (isMissingExpiryColumn(error.message)) return 0;
    console.error("[draft-lifecycle] expire lookup failed", error.message);
    return 0;
  }

  let expired = 0;
  for (const row of data ?? []) {
    const orderId = row.id as string;
    const businessId = row.business_id as string;
    try {
      const claimed = await claimExpireDraft(
        supabase,
        orderId,
        now.toISOString(),
      );
      if (!claimed) continue;
      const { error: historyError } = await supabase
        .from("order_status_history")
        .insert({
          order_id: orderId,
          business_id: businessId,
          from_status: ORDER_STATUS.PENDING_CONFIRMATION,
          to_status: ORDER_STATUS.CANCELLED,
        });
      if (historyError) {
        console.error("[draft-lifecycle] expire history insert failed", {
          orderId,
          error: historyError.message,
        });
      }
      expired += 1;
    } catch (expireError) {
      console.error("[draft-lifecycle] expire order failed", {
        orderId,
        error:
          expireError instanceof Error
            ? expireError.message
            : String(expireError),
      });
    }
  }
  return expired;
}

async function claimExpireDraft(
  supabase: SupabaseClient,
  orderId: string,
  expiredAt: string,
): Promise<boolean> {
  const fullUpdate = {
    status: ORDER_STATUS.CANCELLED,
    draft_expired_at: expiredAt,
    stale_prompt_at: null,
    stale_prompt_parse: null,
  };
  let { data, error } = await supabase
    .from("orders")
    .update(fullUpdate)
    .eq("id", orderId)
    .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
    .select("id")
    .maybeSingle();
  if (error && isMissingStaleColumn(error.message)) {
    const retry = await supabase
      .from("orders")
      .update({
        status: ORDER_STATUS.CANCELLED,
        draft_expired_at: expiredAt,
      })
      .eq("id", orderId)
      .eq("status", ORDER_STATUS.PENDING_CONFIRMATION)
      .select("id")
      .maybeSingle();
    data = retry.data;
    error = retry.error;
  }
  if (error) {
    if (isMissingExpiryColumn(error.message)) return false;
    throw new Error(error.message);
  }
  return Boolean(data?.id);
}

export async function buildLastTimePrefix(params: {
  supabase: SupabaseClient;
  businessId: string;
  threadId: string;
  lang: string;
  newVariantIds: string[];
  now?: Date;
}): Promise<{ orderId: string; line: string } | null> {
  const now = params.now ?? new Date();
  const since = new Date(
    now.getTime() - LAST_TIME_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const { data, error } = await params.supabase
    .from("orders")
    .select("id, created_at, draft_expired_at, draft_last_time_shown_at")
    .eq("business_id", params.businessId)
    .eq("thread_id", params.threadId)
    .not("draft_expired_at", "is", null)
    .gte("draft_expired_at", since)
    .is("draft_last_time_shown_at", null)
    .order("draft_expired_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    if (isMissingExpiryColumn(error.message)) return null;
    console.error("[draft-lifecycle] last-time lookup failed", error.message);
    return null;
  }
  if (!data?.id) return null;

  const oldLines = await loadDraftItemLines(params.supabase, data.id as string);
  const keep = new Set(params.newVariantIds);
  const leftover = oldLines.filter((line) => !keep.has(line.variantId));
  if (!leftover.length) return null;

  return {
    orderId: data.id as string,
    line: t("draft.last_time_line", params.lang, {
      day: draftWeekdayName(data.created_at as string, params.lang),
      items: formatDraftItemLines(leftover),
    }),
  };
}

export async function markDraftLastTimeShown(
  supabase: SupabaseClient,
  orderId: string,
): Promise<void> {
  const { error } = await supabase
    .from("orders")
    .update({ draft_last_time_shown_at: new Date().toISOString() })
    .eq("id", orderId);
  if (error && !isMissingExpiryColumn(error.message)) {
    console.error("[draft-lifecycle] last-time shown save failed", {
      orderId,
      error: error.message,
    });
  }
}
