/**
 * Buyer collection-time proposal. Stores the buyer's words and tells the seller.
 * Unrelated messages fall through to the assistant.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  collectProposalAckText,
  collectProposalSellerText,
  looksLikeCollectionPlace,
  looksLikeCollectionTime,
  proposedCollectText,
} from "@/lib/orders/collect-time";
import { isMissingColumnError } from "@/lib/orders/delivery-options";
import { sellerOrderUrl } from "@/lib/orders/seller-new-order-alert";
import { ORDER_STATUS } from "@/lib/orders/status";
import { trackingUrl } from "@/lib/storefront/url";
import {
  notifySellerOfCollectTime,
  resolveSellerNoticeLang,
} from "@/lib/support/notify-seller";
import { loadTrackingToken } from "@/lib/tracking/token";

export type CollectTimeInboundResult =
  | { handled: true; outcome: Record<string, unknown> }
  | { handled: false };

type ReadyCollectOrder = {
  id: string;
  order_ref: string;
  ready_for_collection_at: string;
};

function missingProposalColumns(message: string | undefined): boolean {
  return Boolean(
    message &&
      (isMissingColumnError(message, "collect_proposed_text") ||
        isMissingColumnError(message, "collect_proposed_at") ||
        isMissingColumnError(message, "collect_confirmed_at") ||
        isMissingColumnError(message, "ready_for_collection_at")),
  );
}

export async function tryHandleCollectTimeProposal(params: {
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
  supabase: SupabaseClient;
  now?: Date;
}): Promise<CollectTimeInboundResult> {
  const timeLike = looksLikeCollectionTime(params.messageText);
  const placeLike = looksLikeCollectionPlace(params.messageText);
  if (!timeLike && !placeLike) return { handled: false };

  if (!timeLike) {
    const flexibleLookup = await params.supabase
      .from("businesses")
      .select("collect_flexible")
      .eq("id", params.businessId)
      .maybeSingle();
    if (flexibleLookup.error) {
      if (isMissingColumnError(flexibleLookup.error.message, "collect_flexible")) {
        return { handled: false };
      }
      throw new Error(flexibleLookup.error.message);
    }
    if (flexibleLookup.data?.collect_flexible !== true) return { handled: false };
  }

  const { data, error } = await params.supabase
    .from("orders")
    .select("id, order_ref, ready_for_collection_at, status, delivery_method")
    .eq("business_id", params.businessId)
    .eq("customer_id", params.customerId)
    .eq("status", ORDER_STATUS.PAID)
    .eq("delivery_method", "collect")
    .not("ready_for_collection_at", "is", null)
    .is("deleted_at", null)
    .order("ready_for_collection_at", { ascending: false })
    .limit(1);
  if (error) {
    if (missingProposalColumns(error.message)) return { handled: false };
    throw new Error(error.message);
  }

  const order = (data ?? [])[0] as ReadyCollectOrder | undefined;
  if (!order?.id || !order.ready_for_collection_at) return { handled: false };

  const text = proposedCollectText(params.messageText);
  if (!text) return { handled: false };
  const now = (params.now ?? new Date()).toISOString();

  const { error: updateError } = await params.supabase
    .from("orders")
    .update({
      collect_proposed_text: text,
      collect_proposed_at: now,
      collect_confirmed_at: null,
      collect_agreed_text: null,
    })
    .eq("id", order.id)
    .eq("business_id", params.businessId)
    .eq("customer_id", params.customerId)
    .eq("status", ORDER_STATUS.PAID);
  if (
    updateError &&
    isMissingColumnError(updateError.message, "collect_agreed_text")
  ) {
    const retry = await params.supabase
      .from("orders")
      .update({
        collect_proposed_text: text,
        collect_proposed_at: now,
        collect_confirmed_at: null,
      })
      .eq("id", order.id)
      .eq("business_id", params.businessId)
      .eq("customer_id", params.customerId)
      .eq("status", ORDER_STATUS.PAID);
    if (retry.error) {
      if (missingProposalColumns(retry.error.message)) return { handled: false };
      throw new Error(retry.error.message);
    }
  } else if (updateError) {
    if (missingProposalColumns(updateError.message)) return { handled: false };
    throw new Error(updateError.message);
  }

  const lang = await getCustomerPreferredLanguage(
    params.supabase,
    params.customerId,
  );
  try {
    await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: params.customerPhoneE164,
      text: collectProposalAckText(
        lang,
        trackingUrl(
          order.order_ref,
          await loadTrackingToken(params.supabase, order.id),
        ),
      ),
      threadId: params.threadId,
      customerId: params.customerId,
      supabase: params.supabase,
    });
  } catch (sendError) {
    console.error("[collect-time] buyer ack failed", {
      orderId: order.id,
      error: sendError instanceof Error ? sendError.message : String(sendError),
    });
  }

  const sellerLang = await resolveSellerNoticeLang(
    params.supabase,
    params.businessId,
  );
  await notifySellerOfCollectTime({
    businessId: params.businessId,
    customerPhoneE164: params.customerPhoneE164,
    orderRef: order.order_ref,
    text: collectProposalSellerText({
      lang: sellerLang,
      orderRef: order.order_ref,
      text,
      url: sellerOrderUrl(order.id),
    }),
    supabase: params.supabase,
  });

  return {
    handled: true,
    outcome: {
      replyAction: "collect_time_proposed",
      orderRef: order.order_ref,
    },
  };
}
