import type { SupabaseClient } from "@supabase/supabase-js";

import {
  generateSupportReply,
  type SupportReplyResult,
} from "@/lib/ai/tasks/support-reply";
import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { withReplyPrefix } from "@/lib/channels/voice-note";
import { t } from "@/lib/i18n";
import {
  getCustomerPreferredLanguage,
  heuristicLanguage,
  maybeUpdatePreferredLanguage,
} from "@/lib/i18n/language";
import {
  buyerReturnAlreadyMessage,
  buyerReturnApprovedMessage,
  buyerReturnNotDeliveredMessage,
  buyerReturnRequestedMessage,
  buyerReturnWhichOrderMessage,
  findCustomerOrderByRef,
  listCustomerDeliveredOrders,
  requestReturn,
  type RequestReturnOutcome,
} from "@/lib/orders/request-return";
import { parseReturnReason } from "@/lib/orders/return-reasons";
import { logKnowledgeGap } from "@/lib/knowledge/gaps";
import { fetchActiveCatalog } from "@/lib/products/catalog";
import { createAdminClient } from "@/lib/supabase/admin";
import { applySupportReplyGuardrail } from "@/lib/support/reply-guardrail";
import { notifySellerOfQuestion } from "@/lib/support/notify-seller";
import {
  applyShopLinkToReply,
  detectGreeting,
  parseShopLinkMode,
  resolveShopLinkShare,
  stripInventedUrls,
  type ShopLinkMode,
} from "@/lib/support/shop-link-share";

/** @deprecated Prefer t("support.other_fallback", lang). */
export const OTHER_FALLBACK_MESSAGE = t("support.other_fallback", "en");

export interface SupportSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface SupportInboundOutcome {
  action: "answered" | "escalated" | "fallback" | "error";
  intent: "question" | "other";
  reply: string;
  escalateToSeller: boolean;
  aiCalled: boolean;
  buyerSend: SupportSendResult;
  sellerNotify?: {
    attempted: boolean;
    ok: boolean;
    messageId?: string;
    error?: string;
    text?: string;
  };
  returnOutcome?: RequestReturnOutcome | { action: "needs_clarification" };
  error?: string;
}

export interface HandleSupportParams {
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
  /** Optional transparency prefix (e.g. voice-note "I heard: … — "). */
  buyerReplyPrefix?: string | null;
  supabase?: SupabaseClient;
  /** Test-only: skip live AI and use this structured result. */
  supportReplyOverride?: SupportReplyResult;
}

/**
 * intent: "question" — generate a context-grounded reply and send it.
 * Return requests call requestReturn() and send a deterministic confirmation.
 * Other escalations also WhatsApp the seller with the buyer's original question.
 */
export async function handleQuestionReply(
  params: HandleSupportParams,
): Promise<SupportInboundOutcome> {
  const supabase = params.supabase ?? createAdminClient();

  // Detect/store conversation language before the AI reply is built.
  await maybeUpdatePreferredLanguage({
    supabase,
    customerId: params.customerId,
    messageText: params.messageText,
    detectedLanguage: heuristicLanguage(params.messageText),
  });

  const preferredLanguage = await getCustomerPreferredLanguage(
    supabase,
    params.customerId,
  );

  let generated: SupportReplyResult;
  try {
    generated =
      params.supportReplyOverride ??
      (await generateSupportReply({
        businessId: params.businessId,
        messageText: params.messageText,
        threadId: params.threadId,
        customerId: params.customerId,
        preferredLanguage,
        supabase,
      }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[support] support_reply failed", {
      businessId: params.businessId,
      threadId: params.threadId,
      error: message,
    });
    return {
      action: "error",
      intent: "question",
      reply: "",
      escalateToSeller: false,
      aiCalled: true,
      buyerSend: { ok: false, error: "ai_failed" },
      error: message,
    };
  }

  await maybeUpdatePreferredLanguage({
    supabase,
    customerId: params.customerId,
    messageText: params.messageText,
    detectedLanguage: generated.language,
  });
  const lang = await getCustomerPreferredLanguage(supabase, params.customerId);

  let reply = generated.reply;
  let escalateToSeller = generated.escalate_to_seller;
  let returnOutcome: SupportInboundOutcome["returnOutcome"];
  let skipBuyerSend = false;
  let skipShopLink = false;

  if (generated.is_return_request) {
    escalateToSeller = false;
    skipShopLink = true;
    const applied = await applyReturnRequest({
      supabase,
      businessId: params.businessId,
      customerId: params.customerId,
      messageText: params.messageText,
      returnOrderRef: generated.return_order_ref,
      returnReason: generated.return_reason,
      returnReasonDetail: generated.return_reason_detail,
      lang,
    });
    reply = applied.reply;
    returnOutcome = applied.returnOutcome;
    skipBuyerSend = applied.returnOutcome?.action === "auto_approved";
  } else {
    // Deterministic allergen/health post-check (Step 23). Never silent.
    let catalog: Awaited<ReturnType<typeof fetchActiveCatalog>> = [];
    try {
      catalog = await fetchActiveCatalog(supabase, params.businessId);
    } catch {
      catalog = [];
    }
    const guarded = applySupportReplyGuardrail({
      reply,
      escalateToSeller,
      products: catalog.map((p) => ({
        id: p.id,
        name: p.name,
        ingredients: p.ingredients,
        allergens_status: p.allergens_status,
        allergens_text: p.allergens_text,
        usage_instructions: p.usage_instructions,
        storage_and_care: p.storage_and_care,
        size_and_fit: p.size_and_fit,
      })),
      buyerMessage: params.messageText,
      handoverMessage: t("support.seller_will_confirm", lang),
      allergyConfirmFooter: t("support.allergy_confirm_footer", lang),
    });
    reply = guarded.reply;
    escalateToSeller = guarded.escalateToSeller;
    if (guarded.blocked) {
      console.info("[support] reply_guardrail_blocked", {
        businessId: params.businessId,
        reason: guarded.reason,
        // No personal data — product id only when known.
        productId: guarded.productId,
      });
      try {
        await logKnowledgeGap({
          businessId: params.businessId,
          productId: guarded.productId,
          questionText: params.messageText,
          supabase,
        });
      } catch (gapErr) {
        console.error(
          "[support] knowledge gap log failed after guardrail",
          gapErr instanceof Error ? gapErr.message : String(gapErr),
        );
      }
    }

    // Strip invented URLs before link append (allowlist filled after resolve).
    reply = stripInventedUrls(reply, []);

    const mode = await loadShopLinkMode(supabase, params.businessId);
    const unmatched =
      escalateToSeller &&
      generated.share_link === "none" &&
      !generated.is_return_request;
    const outOfStockProduct =
      generated.share_link === "product" &&
      generated.share_product_id &&
      catalog.some((p) => {
        if (p.id !== generated.share_product_id) return false;
        return p.variants.every(
          (v) => v.track_inventory && (v.available ?? 0) <= 0,
        );
      });

    const decision = await resolveShopLinkShare({
      businessId: params.businessId,
      threadId: params.threadId,
      customerId: params.customerId,
      messageText: params.messageText,
      lang,
      mode,
      aiShare: {
        share_link: outOfStockProduct ? "none" : generated.share_link,
        share_product_id: outOfStockProduct
          ? null
          : generated.share_product_id,
      },
      suggestReason: outOfStockProduct
        ? "out_of_stock"
        : unmatched
          ? "unmatched"
          : null,
      forceBlock:
        escalateToSeller && detectComplaintFromEscalate(params.messageText),
      supabase,
    });
    const applied = applyShopLinkToReply({ reply, decision, lang });
    reply = applied.reply;
  }

  if (skipShopLink) {
    reply = stripInventedUrls(reply, []);
  }

  reply = withReplyPrefix(params.buyerReplyPrefix, reply);

  const buyerSend = skipBuyerSend
    ? { ok: true }
    : await trySend({
    businessId: params.businessId,
    toPhoneE164: params.customerPhoneE164,
    text: reply,
    threadId: params.threadId,
    customerId: params.customerId,
    supabase,
    label: "buyer support reply",
  });

  let sellerNotify: SupportInboundOutcome["sellerNotify"];
  if (escalateToSeller) {
    sellerNotify = await notifySellerOfQuestion({
      businessId: params.businessId,
      customerPhoneE164: params.customerPhoneE164,
      question: params.messageText,
      supabase,
    });

    // Log scrubbed knowledge gap (no customer/order/message ids). Never block reply.
    try {
      let productId: string | null = null;
      try {
        const catalog = await fetchActiveCatalog(supabase, params.businessId);
        const lower = params.messageText.toLowerCase();
        const hit = catalog.find((p) =>
          p.name.trim() ? lower.includes(p.name.toLowerCase()) : false,
        );
        productId = hit?.id ?? null;
      } catch {
        productId = null;
      }
      await logKnowledgeGap({
        businessId: params.businessId,
        productId,
        questionText: params.messageText,
        supabase,
      });
    } catch (gapErr) {
      console.error(
        "[support] knowledge gap log failed",
        gapErr instanceof Error ? gapErr.message : String(gapErr),
      );
    }
  }

  return {
    action: escalateToSeller ? "escalated" : "answered",
    intent: "question",
    reply,
    escalateToSeller,
    aiCalled: true,
    buyerSend,
    ...(sellerNotify ? { sellerNotify } : {}),
    ...(returnOutcome ? { returnOutcome } : {}),
  };
}

async function applyReturnRequest(params: {
  supabase: SupabaseClient;
  businessId: string;
  customerId: string;
  messageText: string;
  returnOrderRef: string | null;
  returnReason: string | null;
  returnReasonDetail: string | null;
  lang: string;
}): Promise<{
  reply: string;
  returnOutcome: SupportInboundOutcome["returnOutcome"];
}> {
  const delivered = await listCustomerDeliveredOrders(params.supabase, {
    businessId: params.businessId,
    customerId: params.customerId,
  });

  const messageUpper = params.messageText.toUpperCase();
  const mentioned = delivered.filter((order) =>
    messageUpper.includes(order.orderRef.toUpperCase()),
  );

  if (delivered.length > 1 && mentioned.length !== 1) {
    return {
      reply: buyerReturnWhichOrderMessage(
        delivered.map((order) => order.orderRef),
        params.lang,
      ),
      returnOutcome: { action: "needs_clarification" },
    };
  }

  let target: { id: string; orderRef: string; status: string } | null = null;
  if (mentioned.length === 1) {
    target = mentioned[0];
  } else if (params.returnOrderRef) {
    target = await findCustomerOrderByRef(params.supabase, {
      businessId: params.businessId,
      customerId: params.customerId,
      orderRef: params.returnOrderRef,
    });
  } else if (delivered.length === 1) {
    target = delivered[0];
  }

  if (!target) {
    return {
      reply: buyerReturnNotDeliveredMessage({ lang: params.lang }),
      returnOutcome: { action: "not_found" },
    };
  }

  const reason = parseReturnReason(params.returnReason) ?? "other";
  const detail =
    params.returnReasonDetail?.trim() ||
    (reason === "other" ? params.messageText.trim() : null);

  const outcome = await requestReturn(
    params.supabase,
    target.id,
    reason,
    detail,
  );

  if (outcome.action === "requested") {
    return {
      reply: buyerReturnRequestedMessage({
        orderRef: outcome.orderRef,
        reason: outcome.reason,
        detail: outcome.detail,
        lang: params.lang,
      }),
      returnOutcome: outcome,
    };
  }
  if (outcome.action === "auto_approved") {
    return {
      reply: buyerReturnApprovedMessage(
        outcome.orderRef,
        outcome.slipUrl,
        params.lang,
      ),
      returnOutcome: outcome,
    };
  }
  if (outcome.action === "not_delivered") {
    return {
      reply: buyerReturnNotDeliveredMessage({
        orderRef: outcome.orderRef,
        status: outcome.status,
        lang: params.lang,
      }),
      returnOutcome: outcome,
    };
  }
  if (outcome.action === "already_requested") {
    return {
      reply: buyerReturnAlreadyMessage({
        orderRef: outcome.orderRef,
        status: outcome.status,
        lang: params.lang,
      }),
      returnOutcome: outcome,
    };
  }

  return {
    reply: buyerReturnNotDeliveredMessage({
      orderRef: target.orderRef,
      status: target.status,
      lang: params.lang,
    }),
    returnOutcome: outcome,
  };
}

/**
 * intent: "other" — fixed fallback, no AI call.
 * May append a suggested shop link on a greeting when the seller allows it.
 */
export async function handleOtherFallback(
  params: HandleSupportParams,
): Promise<SupportInboundOutcome> {
  const supabase = params.supabase ?? createAdminClient();

  await maybeUpdatePreferredLanguage({
    supabase,
    customerId: params.customerId,
    messageText: params.messageText,
    detectedLanguage: heuristicLanguage(params.messageText),
  });
  const lang = await getCustomerPreferredLanguage(supabase, params.customerId);

  let reply = t("support.other_fallback", lang);
  const mode = await loadShopLinkMode(supabase, params.businessId);
  const decision = await resolveShopLinkShare({
    businessId: params.businessId,
    threadId: params.threadId,
    customerId: params.customerId,
    messageText: params.messageText,
    lang,
    mode,
    aiShare: { share_link: "none", share_product_id: null },
    suggestReason: detectGreeting(params.messageText) ? "greeting" : null,
    supabase,
  });
  reply = applyShopLinkToReply({ reply, decision, lang }).reply;
  reply = withReplyPrefix(params.buyerReplyPrefix, reply);

  const buyerSend = await trySend({
    businessId: params.businessId,
    toPhoneE164: params.customerPhoneE164,
    text: reply,
    threadId: params.threadId,
    customerId: params.customerId,
    supabase,
    label: "other fallback",
  });

  return {
    action: "fallback",
    intent: "other",
    reply,
    escalateToSeller: false,
    aiCalled: false,
    buyerSend,
  };
}

async function loadShopLinkMode(
  supabase: SupabaseClient,
  businessId: string,
): Promise<ShopLinkMode> {
  const { data } = await supabase
    .from("businesses")
    .select("shop_link_in_chats")
    .eq("id", businessId)
    .maybeSingle();
  return parseShopLinkMode(data?.shop_link_in_chats);
}

function detectComplaintFromEscalate(messageText: string): boolean {
  // Used only to block *suggested* links when escalate looks like a complaint.
  // Explicit catalogue asks still share via resolveShopLinkShare.
  return /\b(complaint|refund|dispute|chargeback|réclamation|remboursement|litige)\b/iu.test(
    messageText,
  );
}

async function trySend(params: {
  businessId: string;
  toPhoneE164: string;
  text: string;
  threadId?: string;
  customerId?: string;
  supabase: SupabaseClient;
  label: string;
}): Promise<SupportSendResult> {
  try {
    const sent = await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: params.toPhoneE164,
      text: params.text,
      threadId: params.threadId,
      customerId: params.customerId,
      supabase: params.supabase,
    });
    return { ok: true, messageId: sent.messageId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[support] ${params.label} send failed`, {
      businessId: params.businessId,
      to: params.toPhoneE164,
      error: message,
    });
    return { ok: false, error: message };
  }
}
