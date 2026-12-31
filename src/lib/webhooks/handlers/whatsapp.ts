import { classifyReply } from "@/lib/ai/tasks/reply-classify";
import { parseOrder } from "@/lib/ai/tasks/order-parse";
import {
  allowSimulationHooks,
  warnSimHookIgnoredInProduction,
} from "@/lib/api/runtime-env";
import { twilioWhatsAppAdapter } from "@/lib/channels/adapters/twilio-whatsapp";
import { normaliseAndPersist } from "@/lib/channels/normaliser";
import { isAudioOnlyInbound } from "@/lib/channels/twilio-media";
import { handleVoiceNoteInbound } from "@/lib/channels/voice-note-inbound";
import {
  cancelAwaitingPaymentOrder,
  cancelPendingDraft,
  confirmDraftOrder,
  findAwaitingPaymentForThread,
  findPendingDraftForThread,
} from "@/lib/orders/confirm-draft-order";
import { createDraftOrderFromParse } from "@/lib/orders/create-draft-order";
import {
  maybeHandleStaleDraftAfterParse,
  tryHandleStaleDraftChoiceReply,
} from "@/lib/orders/draft-lifecycle";
import {
  detectDeliveryChoiceReply,
  handleUnclearDeliveryChoice,
  loadShopDeliverySettings,
  offersDeliveryChoice,
  recordDraftDeliveryChoice,
} from "@/lib/orders/delivery-choice-reply";
import {
  classifyNegativeOpener,
  isAffirmativeReply,
  productTermsFromCatalog,
} from "@/lib/orders/detect-reply";
import { fetchActiveCatalog } from "@/lib/products/catalog";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  handleOtherFallback,
  handleQuestionReply,
} from "@/lib/support/handle-inbound";
import { notifySellerOfUnmatchedOrder } from "@/lib/support/notify-seller";
import { parseFormBody } from "@/lib/webhooks/verify/signatures";
import { AI_PAUSED_PARSE, isAiPaused } from "@/lib/inbox/ai-pause";
import { t } from "@/lib/i18n";
import {
  getCustomerPreferredLanguage,
  heuristicLanguage,
  maybeUpdatePreferredLanguage,
} from "@/lib/i18n/language";
import { canAcceptOrders } from "@/lib/stripe/billing-gate";
import { tryHandleBuyerLateCancel } from "@/lib/orders/buyer-cancel-inbound";
import { tryHandleCollectTimeProposal } from "@/lib/orders/collect-time-inbound";
import { handleInboundProcessingFailure } from "@/lib/channels/inbound-crash";
import { cancelPendingReplaysForThread } from "@/lib/channels/pending-replay";
import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import {
  marketingConsentAction,
  recordMarketingOptIn,
  recordMarketingOptOut,
} from "@/lib/customers/consent";

export interface WhatsAppHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

type ReplyOutcome =
  | { handled: true; outcome: Record<string, unknown> }
  | { handled: false };

async function classifyInboundReply(
  text: string,
  productTerms?: string[] | null,
): Promise<{
  classification: "affirmative" | "negative" | "other";
  usedAi: boolean;
}> {
  if (isAffirmativeReply(text)) {
    return { classification: "affirmative", usedAi: false };
  }
  const negativeKind = classifyNegativeOpener(text, { productTerms });
  if (negativeKind === "cancel") {
    return { classification: "negative", usedAi: false };
  }
  if (negativeKind === "correction") {
    // Fall through to order_parse — do not let AI re-label as cancel.
    return { classification: "other", usedAi: false };
  }
  const result = await classifyReply(text);
  return { classification: result.classification, usedAi: true };
}

/**
 * Pre-order_parse intercept: PENDING_CONFIRMATION (Step 10) first, then
 * AWAITING_PAYMENT. PENDING_CONFIRMATION behaviour is unchanged — corrections
 * still fall through to order_parse and update the same draft.
 *
 * AWAITING_PAYMENT: a clear cancel expires Checkout + releases the hold;
 * a change request falls through so Step 9 can supersede the unpaid order.
 */
export async function tryHandleDraftReply(params: {
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
  supabase: ReturnType<typeof createAdminClient>;
}): Promise<ReplyOutcome> {
  const draft = await findPendingDraftForThread(
    params.supabase,
    params.businessId,
    params.threadId,
  );

  if (draft) {
    let productTerms: string[] = [];
    try {
      const catalog = await fetchActiveCatalog(
        params.supabase,
        params.businessId,
      );
      productTerms = productTermsFromCatalog(catalog);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[whatsapp] catalog load for reply classify failed", {
        businessId: params.businessId,
        error: message,
      });
    }

    const deliverySettings = await loadShopDeliverySettings(
      params.supabase,
      params.businessId,
    );
    const bothOptions = offersDeliveryChoice(deliverySettings);
    const currentMethod = draft.delivery_method;
    const choicePending =
      bothOptions &&
      currentMethod !== "collect" &&
      currentMethod !== "delivery";

    // Numbered / word replies — record or change choice before YES.
    if (bothOptions) {
      const parsedChoice = detectDeliveryChoiceReply(
        params.messageText,
        deliverySettings,
      );
      if (parsedChoice) {
        const recorded = await recordDraftDeliveryChoice({
          supabase: params.supabase,
          businessId: params.businessId,
          customerId: params.customerId,
          customerPhoneE164: params.customerPhoneE164,
          threadId: params.threadId,
          orderId: draft.id,
          goodsTotalPence: draft.total_pence,
          settings: deliverySettings,
          method: parsedChoice.method,
          service: parsedChoice.service,
        });
        if (recorded.handled) {
          return {
            handled: true,
            outcome: {
              replyAction: recorded.action,
              usedAi: false,
              ...recorded,
            },
          };
        }
      }
    }

    const staleChoice = await tryHandleStaleDraftChoiceReply({
      supabase: params.supabase,
      businessId: params.businessId,
      customerId: params.customerId,
      customerPhoneE164: params.customerPhoneE164,
      threadId: params.threadId,
      messageText: params.messageText,
    });
    if (staleChoice.handled) {
      return {
        handled: true,
        outcome: staleChoice.outcome,
      };
    }

    const { classification, usedAi } = await classifyInboundReply(
      params.messageText.trim(),
      productTerms,
    );

    // Choice still unanswered: bare yes / unclear → re-ask once, then escalate.
    // Cancel still works; corrections fall through to order_parse.
    if (choicePending) {
      if (classification === "negative") {
        const outcome = await cancelPendingDraft(params.supabase, {
          businessId: params.businessId,
          customerId: params.customerId,
          customerPhoneE164: params.customerPhoneE164,
          threadId: params.threadId,
          orderId: draft.id,
        });
        return {
          handled: true,
          outcome: { replyAction: "cancelled", usedAi, ...outcome },
        };
      }

      const negativeKind = classifyNegativeOpener(params.messageText, {
        productTerms,
      });
      if (negativeKind === "correction") {
        return { handled: false };
      }

      // Affirmative or unclear (non-correction) — never confirm without a choice.
      if (classification === "affirmative" || classification === "other") {
        const unclear = await handleUnclearDeliveryChoice({
          supabase: params.supabase,
          businessId: params.businessId,
          customerId: params.customerId,
          customerPhoneE164: params.customerPhoneE164,
          threadId: params.threadId,
          messageText: params.messageText,
          orderRef: draft.order_ref,
          goodsTotalPence: draft.total_pence,
          settings: deliverySettings,
          orderId: draft.id,
        });
        return {
          handled: true,
          outcome: {
            replyAction: unclear.action,
            usedAi,
            ...unclear,
          },
        };
      }
    }

    if (classification === "affirmative") {
      const outcome = await confirmDraftOrder({
        businessId: params.businessId,
        customerId: params.customerId,
        customerPhoneE164: params.customerPhoneE164,
        threadId: params.threadId,
        orderId: draft.id,
        usedAi,
        supabase: params.supabase,
      });
      const replyAction =
        outcome.action === "confirmed" ? "confirmed" : outcome.action;
      return {
        handled: true,
        outcome: { replyAction, usedAi, ...outcome },
      };
    }

    if (classification === "negative") {
      const outcome = await cancelPendingDraft(params.supabase, {
        businessId: params.businessId,
        customerId: params.customerId,
        customerPhoneE164: params.customerPhoneE164,
        threadId: params.threadId,
        orderId: draft.id,
      });
      return {
        handled: true,
        outcome: { replyAction: "cancelled", usedAi, ...outcome },
      };
    }

    // Corrections / questions fall through to order_parse (Step 9).
    return { handled: false };
  }

  const awaiting = await findAwaitingPaymentForThread(
    params.supabase,
    params.businessId,
    params.threadId,
  );
  if (!awaiting) {
    return { handled: false };
  }

  let awaitingProductTerms: string[] = [];
  try {
    const catalog = await fetchActiveCatalog(
      params.supabase,
      params.businessId,
    );
    awaitingProductTerms = productTermsFromCatalog(catalog);
  } catch {
    /* fall through without catalogue terms */
  }
  const { classification, usedAi } = await classifyInboundReply(
    params.messageText.trim(),
    awaitingProductTerms,
  );

  if (classification === "negative") {
    const outcome = await cancelAwaitingPaymentOrder({
      supabase: params.supabase,
      businessId: params.businessId,
      orderId: awaiting.id,
      notifyBuyer: true,
      customerId: params.customerId,
      customerPhoneE164: params.customerPhoneE164,
      threadId: params.threadId,
    });
    if (outcome.action === "error") {
      return {
        handled: true,
        outcome: {
          replyAction: "error",
          usedAi,
          previousStatus: "AWAITING_PAYMENT",
          ...outcome,
        },
      };
    }
    return {
      handled: true,
      outcome: {
        replyAction: "cancelled",
        usedAi,
        previousStatus: "AWAITING_PAYMENT",
        ...outcome,
      },
    };
  }

  // Change requests (and stray "yes") fall through to order_parse.
  return { handled: false };
}

/**
 * Handles a verified inbound Twilio WhatsApp webhook: parse → normalise →
 * resolve business/customer/thread → persist as an inbound message →
 * (Step 10) intercept affirmative/negative replies on open drafts, and
 * cancel an AWAITING_PAYMENT order when the buyer clearly declines →
 * catalog-grounded order_parse → for intent "order", create/update a
 * PENDING_CONFIRMATION draft (superseding an unpaid AWAITING_PAYMENT
 * order when one exists); for "question", a context-grounded support
 * reply (escalating to the seller when the answer isn't configured); for
 * "other", a fixed fallback.
 *
 * Runs in unauthenticated webhook context, so it uses the service-role client.
 * Every outcome is acknowledged with 200 (with a clear log) so Twilio does not
 * enter a retry loop; transient failures are surfaced in logs.
 */
export async function handleTwilioWhatsApp(
  rawBody: string,
): Promise<WhatsAppHandlerResult> {
  const params = parseFormBody(rawBody);
  const parsed = twilioWhatsAppAdapter.parse(params);
  const supabase = createAdminClient();

  const result = await normaliseAndPersist(parsed, supabase);

  switch (result.status) {
    case "persisted": {
      try {
        return await processPersistedInbound(result, supabase);
      } catch (error) {
        const crash = await handleInboundProcessingFailure({
          supabase,
          businessId: result.message.businessId,
          customerId: result.message.customerId,
          customerPhoneE164: result.message.customerPhone,
          threadId: result.message.threadId,
          inboundMessageId: result.messageId,
          error,
        });
        console.error("[whatsapp] inbound processing crash — apology path", {
          messageId: result.messageId,
          error: crash.errorText,
          apologySent: crash.apologySent,
          apologySkipped: crash.apologySkipped,
        });
        return {
          status: 200,
          body: {
            ok: true,
            handled: true,
            messageId: result.messageId,
            businessId: result.message.businessId,
            customerId: result.message.customerId,
            threadId: result.message.threadId,
            processingError: crash.errorText,
            apologySent: crash.apologySent,
            apologySkipped: crash.apologySkipped,
            apologyMessageId: crash.apologyMessageId,
          },
        };
      }
    }

    case "unresolved_business":
      console.warn("[whatsapp] No business for receiving number", {
        recipient: result.recipientAddress,
      });
      return {
        status: 200,
        body: {
          ok: true,
          handled: false,
          reason: "unresolved_business",
          recipient: result.recipientAddress,
        },
      };

    case "error":
      console.error("[whatsapp] Normalisation failed", { reason: result.reason });
      return {
        status: 200,
        body: {
          ok: true,
          handled: false,
          reason: result.reason,
        },
      };
  }
}

type PersistedInbound = Extract<
  Awaited<ReturnType<typeof normaliseAndPersist>>,
  { status: "persisted" }
>;

async function processPersistedInbound(
  result: PersistedInbound,
  supabase: ReturnType<typeof createAdminClient>,
): Promise<WhatsAppHandlerResult> {
      let parseStored = false;
      const parseError: string | null = null;
      let draftOutcome: Record<string, unknown> | null = null;
      let replyOutcome: Record<string, unknown> | null = null;
      let supportOutcome: Record<string, unknown> | null = null;
      let unmatchedNotify: Record<string, unknown> | null = null;

      // Newer inbound supersedes any queued replay for this thread.
      await cancelPendingReplaysForThread({
        supabase,
        businessId: result.message.businessId,
        threadId: result.message.threadId,
        reason: "Newer inbound on thread — replay superseded",
      }).catch(() => undefined);

      const consentAction = marketingConsentAction(
        result.message.normalisedText ?? "",
      );
      if (consentAction) {
        if (consentAction === "in") {
          await recordMarketingOptIn(
            supabase,
            result.message.customerId,
            "whatsapp_reply",
          );
        } else {
          await recordMarketingOptOut(supabase, result.message.customerId);
        }
        return {
          status: 200,
          body: {
            ok: true,
            handled: true,
            action: consentAction === "in" ? "marketing_opt_in" : "marketing_opt_out",
            messageId: result.messageId,
            customerId: result.message.customerId,
          },
        };
      }

      const { data: billingRow } = await supabase
        .from("businesses")
        .select(
          "stripe_subscription_status, closed_at, dispute_balance_hold",
        )
        .eq("id", result.message.businessId)
        .maybeSingle();
      const shopClosed = Boolean(billingRow?.closed_at);
      if (
        shopClosed ||
        !canAcceptOrders({
          stripe_subscription_status:
            (billingRow?.stripe_subscription_status as string | null) ?? null,
          closed_at: (billingRow?.closed_at as string | null) ?? null,
          dispute_balance_hold:
            (billingRow?.dispute_balance_hold as boolean | null) ?? false,
        })
      ) {
        try {
          const lang = await getCustomerPreferredLanguage(
            supabase,
            result.message.customerId,
          );
          if (shopClosed) {
            const { maybeSendShopClosedReply } = await import(
              "@/lib/privacy/shop-closed-reply"
            );
            await maybeSendShopClosedReply({
              supabase,
              businessId: result.message.businessId,
              customerId: result.message.customerId,
              customerPhoneE164: result.message.customerPhone,
              threadId: result.message.threadId,
              lang,
            });
          } else {
            await sendWhatsAppMessage({
              businessId: result.message.businessId,
              toPhoneE164: result.message.customerPhone,
              text: t("billing.shop_unavailable", lang),
              threadId: result.message.threadId,
              customerId: result.message.customerId,
              supabase,
            });
          }
        } catch (sendError) {
          console.error("[whatsapp] shop-unavailable send failed", {
            messageId: result.messageId,
            error:
              sendError instanceof Error ? sendError.message : String(sendError),
          });
        }
        console.info(
          shopClosed
            ? "[whatsapp] shop closed — skipped order_parse"
            : "[whatsapp] billing gate — skipped order_parse",
          {
            messageId: result.messageId,
            businessId: result.message.businessId,
            status: billingRow?.stripe_subscription_status ?? null,
          },
        );
        return {
          status: 200,
          body: {
            ok: true,
            handled: true,
            messageId: result.messageId,
            businessId: result.message.businessId,
            customerId: result.message.customerId,
            threadId: result.message.threadId,
            customerCreated: result.customerCreated,
            mediaCount: result.message.mediaUrls.length,
            parseStored: false,
            shopUnavailable: true,
          },
        };
      }

      const { data: pauseRow } = await supabase
        .from("customers")
        .select("ai_paused_until")
        .eq("id", result.message.customerId)
        .maybeSingle();
      const aiPaused = isAiPaused(pauseRow?.ai_paused_until as string | null);

      // Voice notes: transcribe before pause short-circuit so the inbox still
      // shows what was heard. Fixed limit/unclear replies are skipped while paused.
      let messageText = result.message.normalisedText;
      let buyerReplyPrefix: string | null = null;
      let voiceOutcome: Record<string, unknown> | null = null;

      const audioOnly = isAudioOnlyInbound({
        text: result.message.normalisedText,
        mediaUrls: result.message.mediaUrls,
        rawPayload: result.message.rawPayload,
      });

      if (audioOnly) {
        const voice = await handleVoiceNoteInbound({
          messageId: result.messageId,
          businessId: result.message.businessId,
          customerId: result.message.customerId,
          customerPhoneE164: result.message.customerPhone,
          threadId: result.message.threadId,
          text: result.message.normalisedText,
          mediaUrls: result.message.mediaUrls,
          rawPayload: result.message.rawPayload,
          skipBuyerReplies: aiPaused,
          supabase,
        });
        voiceOutcome = { kind: voice.kind };

        if (voice.kind === "rejected_too_long") {
          voiceOutcome = { ...voiceOutcome, buyerSend: voice.buyerSend };
          console.info("[whatsapp] voice note rejected (too long/large)", {
            messageId: result.messageId,
            aiPaused,
          });
          return {
            status: 200,
            body: {
              ok: true,
              handled: true,
              messageId: result.messageId,
              businessId: result.message.businessId,
              customerId: result.message.customerId,
              threadId: result.message.threadId,
              customerCreated: result.customerCreated,
              mediaCount: result.message.mediaUrls.length,
              parseStored: false,
              voice: voiceOutcome,
              ...(aiPaused ? { aiPaused: true } : {}),
            },
          };
        }

        if (voice.kind === "unclear" || voice.kind === "error") {
          voiceOutcome = {
            ...voiceOutcome,
            ...(voice.kind === "unclear"
              ? {
                  transcript: voice.transcript,
                  confidence: voice.confidence,
                  buyerSend: voice.buyerSend,
                }
              : { error: voice.error, buyerSend: voice.buyerSend }),
          };
          console.info("[whatsapp] voice note unclear/error — skipped order_parse", {
            messageId: result.messageId,
            kind: voice.kind,
            aiPaused,
          });
          return {
            status: 200,
            body: {
              ok: true,
              handled: true,
              messageId: result.messageId,
              businessId: result.message.businessId,
              customerId: result.message.customerId,
              threadId: result.message.threadId,
              customerCreated: result.customerCreated,
              mediaCount: result.message.mediaUrls.length,
              parseStored: false,
              voice: voiceOutcome,
              ...(aiPaused ? { aiPaused: true } : {}),
            },
          };
        }

        if (voice.kind === "ready") {
          messageText = voice.transcript;
          buyerReplyPrefix = voice.buyerReplyPrefix;
          voiceOutcome = {
            kind: voice.kind,
            transcript: voice.transcript,
            confidence: voice.confidence,
            language: voice.language,
          };
          console.info("[whatsapp] voice note transcribed", {
            messageId: result.messageId,
            confidence: voice.confidence,
            language: voice.language,
            transcriptLength: voice.transcript.length,
          });
        }
      }

      if (aiPaused) {
        // Preserve voice_note transcription metadata when present.
        const { data: existingParse } = await supabase
          .from("messages")
          .select("ai_parse_result")
          .eq("id", result.messageId)
          .maybeSingle();
        const prior =
          existingParse?.ai_parse_result &&
          typeof existingParse.ai_parse_result === "object"
            ? (existingParse.ai_parse_result as Record<string, unknown>)
            : {};
        await supabase
          .from("messages")
          .update({
            ai_parse_result: {
              ...prior,
              ...AI_PAUSED_PARSE,
            },
          })
          .eq("id", result.messageId);
        console.info("[whatsapp] AI paused — skipped order_parse/support_reply", {
          messageId: result.messageId,
          customerId: result.message.customerId,
          aiPausedUntil: pauseRow?.ai_paused_until,
          voiceNote: Boolean(voiceOutcome),
        });

        return {
          status: 200,
          body: {
            ok: true,
            handled: true,
            messageId: result.messageId,
            businessId: result.message.businessId,
            customerId: result.message.customerId,
            threadId: result.message.threadId,
            customerCreated: result.customerCreated,
            mediaCount: result.message.mediaUrls.length,
            parseStored: false,
            aiPaused: true,
            ...(voiceOutcome ? { voice: voiceOutcome } : {}),
          },
        };
      }

      // Conversation language BEFORE any buyer reply: clear lexical signal
      // updates preferred_language so draft-reply / first draft use the right lang.
      // Ambiguous short messages (oui/ok/2) inherit. AI refine runs after parse.
      await maybeUpdatePreferredLanguage({
        supabase,
        customerId: result.message.customerId,
        messageText,
        detectedLanguage: heuristicLanguage(messageText),
      });

      // Payment-complaint phrases (EN/FR): urgent flag + fixed reply; skip AI.
      try {
        const { maybeHandlePaymentComplaint } = await import(
          "@/lib/support/handle-complaint"
        );
        const complaint = await maybeHandlePaymentComplaint({
          supabase,
          businessId: result.message.businessId,
          customerId: result.message.customerId,
          customerPhoneE164: result.message.customerPhone,
          threadId: result.message.threadId,
          messageText,
        });
        if (complaint.matched) {
          console.info("[whatsapp] payment complaint handled", {
            messageId: result.messageId,
            orderId: complaint.orderId,
            buyerReplied: complaint.buyerReplied,
          });
          return {
            status: 200,
            body: {
              ok: true,
              handled: true,
              messageId: result.messageId,
              businessId: result.message.businessId,
              customerId: result.message.customerId,
              threadId: result.message.threadId,
              paymentComplaint: true,
              ...(voiceOutcome ? { voice: voiceOutcome } : {}),
            },
          };
        }
      } catch (complaintError) {
        console.error("[whatsapp] complaint detection failed — continuing", {
          messageId: result.messageId,
          error:
            complaintError instanceof Error
              ? complaintError.message
              : String(complaintError),
        });
      }

      // Buyer late-cancel (34b-3c-1) runs BEFORE draft-reply so CONFIRM can
      // finish a pending cancel. YES/OUI and unrelated messages are unchanged.
      let replyHandled = false;
      try {
        const lateCancel = await tryHandleBuyerLateCancel({
          businessId: result.message.businessId,
          customerId: result.message.customerId,
          customerPhoneE164: result.message.customerPhone,
          threadId: result.message.threadId,
          messageText,
          supabase,
        });
        if (lateCancel.handled) {
          replyHandled = true;
          replyOutcome = lateCancel.outcome;
          console.info("[whatsapp] buyer late-cancel handled", {
            messageId: result.messageId,
            replyAction: lateCancel.outcome.replyAction,
          });
        }
      } catch (lateCancelError) {
        const message =
          lateCancelError instanceof Error
            ? lateCancelError.message
            : String(lateCancelError);
        console.error("[whatsapp] buyer late-cancel failed — falling through", {
          messageId: result.messageId,
          error: message,
        });
      }

      // Collection time proposal runs after late-cancel. Unrelated messages
      // and questions without a time fall through to the assistant.
      try {
        if (!replyHandled) {
          const collectTime = await tryHandleCollectTimeProposal({
            businessId: result.message.businessId,
            customerId: result.message.customerId,
            customerPhoneE164: result.message.customerPhone,
            threadId: result.message.threadId,
            messageText,
            supabase,
          });
          if (collectTime.handled) {
            replyHandled = true;
            replyOutcome = collectTime.outcome;
            console.info("[whatsapp] collect time proposal handled", {
              messageId: result.messageId,
              replyAction: collectTime.outcome.replyAction,
            });
          }
        }
      } catch (collectTimeError) {
        const message =
          collectTimeError instanceof Error
            ? collectTimeError.message
            : String(collectTimeError);
        console.error("[whatsapp] collect time proposal failed — falling through", {
          messageId: result.messageId,
          error: message,
        });
      }

      // Intercept yes/no on PENDING_CONFIRMATION, and cancel on
      // AWAITING_PAYMENT, BEFORE order_parse so corrections still parse.
      try {
        if (!replyHandled) {
          const reply = await tryHandleDraftReply({
            businessId: result.message.businessId,
            customerId: result.message.customerId,
            customerPhoneE164: result.message.customerPhone,
            threadId: result.message.threadId,
            messageText,
            supabase,
          });
          if (reply.handled) {
            replyHandled = true;
            replyOutcome = reply.outcome;
            console.info("[whatsapp] draft-reply handled", {
              messageId: result.messageId,
              replyAction: reply.outcome.replyAction,
              usedAi: reply.outcome.usedAi,
            });
          }
        }
      } catch (replyError) {
        const message =
          replyError instanceof Error ? replyError.message : String(replyError);
        console.error("[whatsapp] draft-reply failed — falling through to order_parse", {
          messageId: result.messageId,
          error: message,
        });
        replyOutcome = { replyAction: "error", error: message };
      }

      if (!replyHandled) {
        // Run order_parse on every inbound customer message. Uncaught failures
        // bubble to the outer catch-all (apology + seller banner). Voice-note
        // transcripts use the same path as typed text.
        {
          if (process.env.INBOUND_SIMULATE_ERROR === "ai_timeout") {
            if (!allowSimulationHooks()) {
              warnSimHookIgnoredInProduction("INBOUND_SIMULATE_ERROR");
            } else {
              throw new Error("AI gateway timeout");
            }
          }

          const preferredLanguage = await getCustomerPreferredLanguage(
            supabase,
            result.message.customerId,
          );
          const parseResult = await parseOrder({
            businessId: result.message.businessId,
            messageText,
            threadId: result.message.threadId,
            preferredLanguage,
            supabase,
          });

          await maybeUpdatePreferredLanguage({
            supabase,
            customerId: result.message.customerId,
            messageText,
            detectedLanguage: parseResult.language,
          });

          const voiceMeta =
            voiceOutcome && typeof voiceOutcome === "object"
              ? {
                  voice_note: true,
                  transcribed: true,
                  language:
                    typeof voiceOutcome.language === "string"
                      ? voiceOutcome.language
                      : undefined,
                  confidence:
                    typeof voiceOutcome.confidence === "string"
                      ? voiceOutcome.confidence
                      : undefined,
                }
              : null;

          if (process.env.INBOUND_SIMULATE_ERROR === "db_after_parse") {
            if (!allowSimulationHooks()) {
              warnSimHookIgnoredInProduction("INBOUND_SIMULATE_ERROR");
            } else {
              throw new Error("database error after parse");
            }
          }

          const { error: updateError } = await supabase
            .from("messages")
            .update({
              ai_parse_result: voiceMeta
                ? { ...parseResult, ...voiceMeta }
                : parseResult,
            })
            .eq("id", result.messageId);

          if (updateError) {
            throw new Error(
              `Failed to store ai_parse_result: ${updateError.message}`,
            );
          }

          {
            parseStored = true;
            console.info("[whatsapp] order_parse stored", {
              messageId: result.messageId,
              intent: parseResult.intent,
              confidence: parseResult.confidence,
              itemCount: parseResult.items.length,
              needsClarification: parseResult.needs_clarification,
            });

            if (parseResult.needs_clarification) {
              try {
                const notify = await notifySellerOfUnmatchedOrder({
                  businessId: result.message.businessId,
                  customerPhoneE164: result.message.customerPhone,
                  buyerMessage: messageText,
                  supabase,
                });
                unmatchedNotify = { ...notify };
                console.info("[whatsapp] unmatched-order seller notify", {
                  messageId: result.messageId,
                  attempted: notify.attempted,
                  ok: notify.ok,
                });
              } catch (notifyError) {
                const message =
                  notifyError instanceof Error
                    ? notifyError.message
                    : String(notifyError);
                console.error("[whatsapp] unmatched-order seller notify failed", {
                  messageId: result.messageId,
                  error: message,
                });
                unmatchedNotify = { attempted: true, ok: false, error: message };
              }
            }

            let staleHandled = false;
            try {
              const stale = await maybeHandleStaleDraftAfterParse({
                supabase,
                businessId: result.message.businessId,
                customerId: result.message.customerId,
                customerPhoneE164: result.message.customerPhone,
                threadId: result.message.threadId,
                messageText,
                parseResult,
              });
              if (stale.handled) {
                staleHandled = true;
                draftOutcome = { ...stale.outcome };
                console.info("[whatsapp] stale-draft outcome", {
                  messageId: result.messageId,
                  replyAction: stale.outcome.replyAction,
                });
              }
            } catch (staleError) {
              const message =
                staleError instanceof Error
                  ? staleError.message
                  : String(staleError);
              console.error("[whatsapp] stale-draft check failed", {
                messageId: result.messageId,
                error: message,
              });
            }

            if (!staleHandled && parseResult.intent === "order") {
              // Step 9: draft confirmation / clarification. Failures are logged
              // but must not fail the inbound webhook.
              try {
                const outcome = await createDraftOrderFromParse({
                  businessId: result.message.businessId,
                  customerId: result.message.customerId,
                  customerPhoneE164: result.message.customerPhone,
                  threadId: result.message.threadId,
                  parseResult,
                  buyerReplyPrefix,
                  supabase,
                  inboundMessageId: result.messageId,
                });
                draftOutcome = { ...outcome };
                console.info("[whatsapp] draft-order outcome", {
                  messageId: result.messageId,
                  action: outcome.action,
                });
              } catch (draftError) {
                const message =
                  draftError instanceof Error
                    ? draftError.message
                    : String(draftError);
                console.error("[whatsapp] draft-order failed", {
                  messageId: result.messageId,
                  error: message,
                });
                draftOutcome = { action: "error", error: message };
              }
            } else if (!staleHandled && parseResult.intent === "question") {
              try {
                const outcome = await handleQuestionReply({
                  businessId: result.message.businessId,
                  customerId: result.message.customerId,
                  customerPhoneE164: result.message.customerPhone,
                  threadId: result.message.threadId,
                  messageText,
                  buyerReplyPrefix,
                  supabase,
                });
                supportOutcome = { ...outcome };
                console.info("[whatsapp] support-reply outcome", {
                  messageId: result.messageId,
                  action: outcome.action,
                  escalateToSeller: outcome.escalateToSeller,
                  aiCalled: outcome.aiCalled,
                });
                const { error: escalateStoreError } = await supabase
                  .from("messages")
                  .update({
                    ai_parse_result: {
                      ...parseResult,
                      ...(voiceMeta ?? {}),
                      escalate_to_seller: outcome.escalateToSeller,
                    },
                  })
                  .eq("id", result.messageId);
                if (escalateStoreError) {
                  console.error("[whatsapp] Failed to store escalate_to_seller", {
                    messageId: result.messageId,
                    error: escalateStoreError.message,
                  });
                }
              } catch (supportError) {
                const message =
                  supportError instanceof Error
                    ? supportError.message
                    : String(supportError);
                console.error("[whatsapp] support-reply failed", {
                  messageId: result.messageId,
                  error: message,
                });
                supportOutcome = { action: "error", error: message };
              }
            } else if (!staleHandled) {
              try {
                const outcome = await handleOtherFallback({
                  businessId: result.message.businessId,
                  customerId: result.message.customerId,
                  customerPhoneE164: result.message.customerPhone,
                  threadId: result.message.threadId,
                  messageText,
                  supabase,
                });
                supportOutcome = { ...outcome };
                console.info("[whatsapp] other-fallback outcome", {
                  messageId: result.messageId,
                  action: outcome.action,
                  aiCalled: outcome.aiCalled,
                });
              } catch (fallbackError) {
                const message =
                  fallbackError instanceof Error
                    ? fallbackError.message
                    : String(fallbackError);
                console.error("[whatsapp] other-fallback failed", {
                  messageId: result.messageId,
                  error: message,
                });
                supportOutcome = { action: "error", error: message };
              }
            }
          }
        }
      }

      console.info("[whatsapp] Inbound message normalised", {
        messageId: result.messageId,
        businessId: result.message.businessId,
        customerId: result.message.customerId,
        customerPhone: result.message.customerPhone,
        threadId: result.message.threadId,
        customerCreated: result.customerCreated,
        threadCreated: result.threadCreated,
        mediaCount: result.message.mediaUrls.length,
        hasText: messageText.length > 0,
        voiceNote: Boolean(voiceOutcome),
        parseStored,
        replyAction: replyOutcome?.replyAction ?? null,
        draftAction: draftOutcome?.action ?? null,
        supportAction: supportOutcome?.action ?? null,
      });

      return {
        status: 200,
        body: {
          ok: true,
          handled: true,
          messageId: result.messageId,
          businessId: result.message.businessId,
          customerId: result.message.customerId,
          threadId: result.message.threadId,
          customerCreated: result.customerCreated,
          mediaCount: result.message.mediaUrls.length,
          parseStored,
          ...(parseError ? { parseError } : {}),
          ...(voiceOutcome ? { voice: voiceOutcome } : {}),
          ...(replyOutcome ? { reply: replyOutcome } : {}),
          ...(draftOutcome ? { draft: draftOutcome } : {}),
          ...(supportOutcome ? { support: supportOutcome } : {}),
          ...(unmatchedNotify ? { unmatchedNotify } : {}),
        },
      };
}
