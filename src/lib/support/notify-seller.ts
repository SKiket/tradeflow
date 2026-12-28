import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { isInServiceWindow } from "@/lib/channels/service-window";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  isTemplatesEnabled,
  lookupApprovedTemplate,
} from "@/lib/channels/templates/lookup";
import type { TemplateKey } from "@/lib/channels/templates/registry";
import { autoLabelFailureReason } from "@/lib/orders/auto-label-failure";
import { sellerLabelFailure } from "@/lib/orders/label-copy";
import { publicAppOrigin } from "@/lib/storefront/url";

export interface SellerNotifyResult {
  attempted: boolean;
  ok: boolean;
  messageId?: string;
  error?: string;
  text?: string;
  reason?: string;
}

/** Business language if set, otherwise the seller WhatsApp customer's language. */
export async function resolveSellerNoticeLang(
  supabase: SupabaseClient,
  businessId: string,
): Promise<"en" | "fr"> {
  const raw = await getBusinessSellerLanguage(supabase, businessId);
  if (raw?.trim()) {
    return raw.trim().toLowerCase().startsWith("fr") ? "fr" : "en";
  }
  const { data: business } = await supabase
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", businessId)
    .maybeSingle();
  const phone = business?.seller_whatsapp_phone_e164?.trim();
  if (!phone) return "en";
  const { data: customer } = await supabase
    .from("customers")
    .select("preferred_language")
    .eq("business_id", businessId)
    .eq("phone_e164", phone)
    .maybeSingle();
  const lang =
    typeof customer?.preferred_language === "string"
      ? customer.preferred_language
      : "";
  return lang.trim().toLowerCase().startsWith("fr") ? "fr" : "en";
}

/**
 * WhatsApp the seller that a buyer proposed a collection time.
 * Freeform inside the seller window; otherwise seller_needs_attention.
 */
export async function notifySellerOfCollectTime(params: {
  businessId: string;
  customerPhoneE164: string;
  orderRef: string;
  text: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  return notifySeller({
    businessId: params.businessId,
    text: params.text,
    supabase: params.supabase,
    label: "seller collect time",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: params.customerPhoneE164,
        ref: params.orderRef,
      },
    },
  });
}

/**
 * WhatsApp the seller about a support question the assistant could not answer.
 */
export async function notifySellerOfQuestion(params: {
  businessId: string;
  customerPhoneE164: string;
  question: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const quoted = params.question.trim();
  const text = [
    "A buyer asked a question your shop assistant couldn't answer from your settings:",
    "",
    `"${quoted}"`,
    "",
    `Buyer WhatsApp: ${params.customerPhoneE164}`,
    "",
    "Please reply to them directly.",
  ].join("\n");

  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller question escalate",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: params.customerPhoneE164,
        ref: "support question",
      },
    },
  });
}

/**
 * WhatsApp the seller when order_parse could not confidently match an order.
 * Buyer-facing clarification is unchanged — this is seller visibility only.
 */
export async function notifySellerOfUnmatchedOrder(params: {
  businessId: string;
  customerPhoneE164: string;
  buyerMessage: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const quoted = params.buyerMessage.trim();
  const text = [
    "A buyer tried to order something we couldn't match:",
    "",
    `"${quoted}"`,
    "",
    `Buyer WhatsApp: ${params.customerPhoneE164}`,
    "",
    "Please reply to them directly.",
  ].join("\n");

  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller unmatched order",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: params.customerPhoneE164,
        ref: "unmatched order",
      },
    },
  });
}

/**
 * WhatsApp the seller when a buyer confirmed a draft but Connect cannot
 * take card/destination charges yet. Order stays unpaid (PENDING_CONFIRMATION).
 */
export async function notifySellerOfPaymentsUnavailable(params: {
  businessId: string;
  orderRef: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const text = `A buyer confirmed order ${params.orderRef}, but card payments are not ready on your Stripe account. Finish payment setup in Jelillow Settings → Stripe so you can send a payment link. The order is saved and unpaid.`;
  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller payments unavailable",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: "buyer",
        ref: params.orderRef,
      },
    },
  });
}

/**
 * WhatsApp the seller when a buyer could not choose collection vs delivery
 * after two unclear replies. Draft stays PENDING_CONFIRMATION.
 */
export async function notifySellerOfUnclearDeliveryChoice(params: {
  businessId: string;
  orderRef: string;
  customerPhoneE164: string;
  buyerReply: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const quoted = params.buyerReply.trim();
  const text = [
    `A buyer couldn't choose collection or delivery for draft order ${params.orderRef}.`,
    "",
    `Buyer WhatsApp: ${params.customerPhoneE164}`,
    `Last reply: "${quoted}"`,
    "",
    "Please message them directly.",
  ].join("\n");

  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller unclear delivery choice",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: params.customerPhoneE164,
        ref: params.orderRef,
      },
    },
  });
}

/**
 * WhatsApp the seller once when an unpaid-order payment reminder permanently
 * failed after retries. Order page also shows a banner.
 */
export async function notifySellerOfPaymentReminderFailed(params: {
  businessId: string;
  orderRef: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const text = `We could not send the unpaid-order payment reminder for ${params.orderRef} after several tries. Open the order in your Jelillow dashboard — the buyer may still need a payment link.`;
  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller payment reminder failed",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: "buyer",
        ref: params.orderRef,
      },
    },
  });
}

/**
 * WhatsApp the seller when a cooling-off return was auto-approved.
 * Distinct from notifySellerOfReturnRequest — no approve/decline action.
 */
export async function notifySellerOfAutoApprovedReturn(params: {
  businessId: string;
  orderRef: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const text = `A return has been automatically approved under the buyer's statutory cooling-off right — no action needed from you. Order ${params.orderRef}.`;
  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller return auto-approved",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: "buyer",
        ref: params.orderRef,
      },
    },
  });
}

/**
 * WhatsApp the seller when a payment-complaint phrase is detected.
 * Uses existing seller_needs_attention template.
 */
export async function notifySellerOfComplaint(params: {
  businessId: string;
  customerPhoneE164: string;
  orderRef: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const text = `A buyer (${params.customerPhoneE164}) mentioned a payment complaint on ${params.orderRef}. Open your Jelillow inbox to reply — do not argue about refunds in chat.`;
  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller payment complaint",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: params.customerPhoneE164,
        ref: params.orderRef,
      },
    },
  });
}

export type SellerDeliveryIssueKind = "returned" | "failed";

/** Fixed phrases only — never free text from the carrier. */
export function deliveryIssuePhrase(
  kind: SellerDeliveryIssueKind,
  lang: "en" | "fr" = "en",
): string {
  if (kind === "returned") {
    return lang === "fr" ? "retour à l'expéditeur" : "returned to sender";
  }
  return lang === "fr" ? "échec de livraison" : "delivery failed";
}

/**
 * WhatsApp the seller when Shippo reports RETURNED or FAILURE.
 * {{2}} is always one of the fixed phrases above.
 */
export async function notifySellerOfDeliveryIssue(params: {
  businessId: string;
  orderRef: string;
  issue: SellerDeliveryIssueKind;
  supabase: SupabaseClient;
  /** e.g. "parcel 2 of 2" — included when the order has shipment rows. */
  parcelLabel?: string;
}): Promise<SellerNotifyResult> {
  const rawLang = await getBusinessSellerLanguage(
    params.supabase,
    params.businessId,
  );
  const sellerLang = rawLang === "fr" ? "fr" : "en";
  const phrase = deliveryIssuePhrase(params.issue, sellerLang);
  const parcel = params.parcelLabel?.trim();
  const issueVar = parcel ? `${phrase} (${parcel})` : phrase;
  const text =
    sellerLang === "fr"
      ? parcel
        ? `Il y a un problème de livraison pour la commande ${params.orderRef} (${parcel}) : le transporteur signale ${phrase}. Ouvrez votre tableau de bord Jelillow pour plus de détails.`
        : `Il y a un problème de livraison pour la commande ${params.orderRef} : le transporteur signale ${phrase}. Ouvrez votre tableau de bord Jelillow pour plus de détails.`
      : parcel
        ? `There is a delivery problem with order ${params.orderRef} (${parcel}): the carrier reports ${phrase}. Open your Jelillow dashboard for details.`
        : `There is a delivery problem with order ${params.orderRef}: the carrier reports ${phrase}. Open your Jelillow dashboard for details.`;

  return notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller delivery issue",
    template: {
      key: "seller_delivery_issue",
      variables: {
        orderRef: params.orderRef,
        issue: issueVar,
      },
    },
  });
}

const AUTO_LABEL_NOTIFY_FAIL = {
  attempted: false,
  ok: false,
  reason: "outside_window_or_failed",
} as const;

/**
 * WhatsApp the seller after automatic label buying.
 * Inside the 24h window: free-form EN/FR. Outside the window: only the
 * dedicated label templates, and only once they are approved. Never uses
 * seller_needs_attention.
 */
export async function notifySellerOfAutoLabels(params: {
  businessId: string;
  lang: "en" | "fr";
  boughtOrders: number;
  boughtParcels: number;
  attention: Array<{ orderRef: string; orderId: string; reason: string }>;
  dashboardUrl: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const lines: string[] = [];
  if (params.boughtOrders > 0) {
    lines.push(
      params.lang === "fr"
        ? `Étiquettes achetées pour ${params.boughtOrders} commande${params.boughtOrders === 1 ? "" : "s"} (${params.boughtParcels} colis). Imprimez-les dans votre tableau de bord : ${params.dashboardUrl}`
        : `Labels bought for ${params.boughtOrders} order${params.boughtOrders === 1 ? "" : "s"} (${params.boughtParcels} parcel${params.boughtParcels === 1 ? "" : "s"}). Print them in your dashboard: ${params.dashboardUrl}.`,
    );
  }
  if (params.attention.length) {
    const bits = params.attention.map((row) => {
      const reason = autoLabelFailureReason(row.reason) ?? row.reason;
      const mapped = sellerLabelFailure({
        reason,
        bought: reason === "partial" ? 1 : 0,
        total: reason === "partial" ? 2 : 0,
        lang: params.lang,
      });
      const orderUrl = `${publicAppOrigin()}/dashboard/orders/${row.orderId}`;
      return `${row.orderRef}: ${mapped.message} ${orderUrl}`;
    });
    lines.push(
      params.lang === "fr"
        ? `${params.attention.length} commande${params.attention.length === 1 ? "" : "s"} demandent votre attention : ${bits.join(" · ")}`
        : `${params.attention.length} order${params.attention.length === 1 ? "" : "s"} need your attention: ${bits.join(" · ")}`,
    );
  }
  const text = lines.join("\n");

  const { data: business, error } = await params.supabase
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", params.businessId)
    .maybeSingle();
  if (error) {
    return {
      attempted: true,
      ok: false,
      error: error.message,
      reason: "outside_window_or_failed",
      text,
    };
  }
  const sellerPhone = business?.seller_whatsapp_phone_e164?.trim();
  if (!sellerPhone) {
    return {
      attempted: false,
      ok: false,
      error: "no_seller_whatsapp_phone_e164",
      reason: "outside_window_or_failed",
      text,
    };
  }

  const { data: customer } = await params.supabase
    .from("customers")
    .select("last_customer_message_at")
    .eq("business_id", params.businessId)
    .eq("phone_e164", sellerPhone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null) ?? null,
  });

  if (inWindow) {
    const sent = await notifySeller({
      businessId: params.businessId,
      text,
      supabase: params.supabase,
      label: "seller auto labels",
    });
    if (sent.ok) return sent;
    return { ...sent, ok: false, reason: "outside_window_or_failed" };
  }

  if (!isTemplatesEnabled()) {
    return { ...AUTO_LABEL_NOTIFY_FAIL, text };
  }

  const pending: Array<{
    key: TemplateKey;
    variables: Record<string, string>;
    text: string;
  }> = [];
  if (params.boughtOrders > 0) {
    const approved = await lookupApprovedTemplate({
      supabase: params.supabase,
      key: "seller_labels_bought",
      language: params.lang,
      businessId: params.businessId,
    });
    if (!approved) return { ...AUTO_LABEL_NOTIFY_FAIL, text };
    pending.push({
      key: "seller_labels_bought",
      variables: {
        orderCount: String(params.boughtOrders),
        parcelCount: String(params.boughtParcels),
        url: params.dashboardUrl,
      },
      text:
        params.lang === "fr"
          ? `Les étiquettes d'expédition ont été achetées pour ${params.boughtOrders} commandes couvrant ${params.boughtParcels} colis. Imprimez-les depuis votre tableau de bord Jelillow sur ${params.dashboardUrl}. Merci.`
          : `Shipping labels were bought for ${params.boughtOrders} orders covering ${params.boughtParcels} parcels. Print them from your Jelillow dashboard at ${params.dashboardUrl}. Thank you.`,
    });
  }
  if (params.attention.length) {
    const approved = await lookupApprovedTemplate({
      supabase: params.supabase,
      key: "seller_labels_attention",
      language: params.lang,
      businessId: params.businessId,
    });
    if (!approved) return { ...AUTO_LABEL_NOTIFY_FAIL, text };
    pending.push({
      key: "seller_labels_attention",
      variables: {
        orderCount: String(params.attention.length),
        url: params.dashboardUrl,
      },
      text:
        params.lang === "fr"
          ? `L'achat automatique d'étiquettes demande votre attention pour ${params.attention.length} commandes. Ouvrez votre tableau de bord Jelillow sur ${params.dashboardUrl} pour les vérifier.`
          : `Automatic label buying needs your attention on ${params.attention.length} orders. Open your Jelillow dashboard at ${params.dashboardUrl} to review them.`,
    });
  }

  let last: SellerNotifyResult = { ...AUTO_LABEL_NOTIFY_FAIL, text };
  for (const item of pending) {
    last = await notifySeller({
      businessId: params.businessId,
      text: item.text,
      supabase: params.supabase,
      label: "seller auto labels",
      template: { key: item.key, variables: item.variables },
    });
    if (!last.ok) {
      return { ...last, ok: false, reason: "outside_window_or_failed" };
    }
  }
  return last;
}

/**
 * WhatsApp the seller a grouped pack reminder.
 * Inside the 24h window: free-form EN/FR. Outside the window: only the
 * dedicated pack-reminder templates, and only once they are approved. Never
 * uses seller_needs_attention.
 */
export async function notifySellerOfPackReminder(params: {
  businessId: string;
  lang: "en" | "fr";
  kind: "reminder" | "overdue";
  orderCount: number;
  cutoffHour: number;
  text: string;
  dashboardUrl: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const text = params.text;
  const { data: business, error } = await params.supabase
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", params.businessId)
    .maybeSingle();
  if (error) {
    return {
      attempted: true,
      ok: false,
      error: error.message,
      reason: "outside_window_or_failed",
      text,
    };
  }
  const sellerPhone = business?.seller_whatsapp_phone_e164?.trim();
  if (!sellerPhone) {
    return {
      attempted: false,
      ok: false,
      error: "no_seller_whatsapp_phone_e164",
      reason: "outside_window_or_failed",
      text,
    };
  }

  const { data: customer } = await params.supabase
    .from("customers")
    .select("last_customer_message_at")
    .eq("business_id", params.businessId)
    .eq("phone_e164", sellerPhone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null) ?? null,
  });

  if (inWindow) {
    const sent = await notifySeller({
      businessId: params.businessId,
      text,
      supabase: params.supabase,
      label: "seller pack reminder",
    });
    if (sent.ok) return sent;
    return { ...sent, ok: false, reason: "outside_window_or_failed" };
  }

  if (!isTemplatesEnabled()) {
    return { ...AUTO_LABEL_NOTIFY_FAIL, text };
  }

  const key: TemplateKey =
    params.kind === "overdue" ? "seller_pack_overdue" : "seller_pack_reminder";
  const approved = await lookupApprovedTemplate({
    supabase: params.supabase,
    key,
    language: params.lang,
    businessId: params.businessId,
  });
  if (!approved) return { ...AUTO_LABEL_NOTIFY_FAIL, text };

  const cutoff = `${String(params.cutoffHour).padStart(2, "0")}:00`;
  const sent = await notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller pack reminder",
    template: {
      key,
      variables: {
        orderCount: String(params.orderCount),
        cutoff,
        url: params.dashboardUrl,
      },
    },
  });
  if (sent.ok) return sent;
  return { ...sent, ok: false, reason: "outside_window_or_failed" };
}

/**
 * WhatsApp the seller when a buyer cancels a late unshipped order.
 * Inside the 24h window: free-form EN/FR. Outside the window: only the
 * dedicated seller_order_cancelled template, and only once approved.
 * Never uses seller_needs_attention.
 */
export async function notifySellerOfBuyerCancel(params: {
  businessId: string;
  orderId: string;
  orderRef: string;
  amountLabel: string;
  labelsAlreadyBought: boolean;
  failed: boolean;
  auto?: boolean;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const lang = await resolveSellerNoticeLang(
    params.supabase,
    params.businessId,
  );
  const url = `${publicAppOrigin()}/dashboard/orders/${params.orderId}`;
  let text: string;
  if (params.failed) {
    text =
      lang === "fr"
        ? `Nous n'avons pas pu annuler la commande ${params.orderRef} pour le moment. Vérifiez la commande dans votre tableau de bord Jelillow.`
        : `We could not cancel order ${params.orderRef} right now. Please check the order in your Jelillow dashboard.`;
  } else if (params.auto) {
    text =
      lang === "fr"
        ? `La commande ${params.orderRef} a été annulée automatiquement parce qu'elle n'a pas été emballée à temps. Elle a été remboursée intégralement et le stock a été remis en vente.`
        : `Order ${params.orderRef} was cancelled automatically because it was not packed in time. It has been refunded in full and the stock returned.`;
  } else {
    text =
      lang === "fr"
        ? `La commande ${params.orderRef} a été annulée par l'acheteur parce qu'elle était en retard. Elle a été remboursée intégralement et le stock a été remis en vente.`
        : `Order ${params.orderRef} was cancelled by the buyer because it was late. It has been refunded in full and the stock returned.`;
    if (params.labelsAlreadyBought) {
      text +=
        lang === "fr"
          ? " Des étiquettes avaient déjà été achetées pour cette commande."
          : " Labels had already been bought for this order.";
    }
  }

  const { data: business, error } = await params.supabase
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", params.businessId)
    .maybeSingle();
  if (error) {
    return {
      attempted: true,
      ok: false,
      error: error.message,
      reason: "outside_window_or_failed",
      text,
    };
  }
  const sellerPhone = business?.seller_whatsapp_phone_e164?.trim();
  if (!sellerPhone) {
    return {
      attempted: false,
      ok: false,
      error: "no_seller_whatsapp_phone_e164",
      reason: "outside_window_or_failed",
      text,
    };
  }

  const { data: customer } = await params.supabase
    .from("customers")
    .select("last_customer_message_at")
    .eq("business_id", params.businessId)
    .eq("phone_e164", sellerPhone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null) ?? null,
  });

  if (inWindow) {
    const sent = await notifySeller({
      businessId: params.businessId,
      text,
      supabase: params.supabase,
      label: "seller buyer cancel",
    });
    if (sent.ok) return sent;
    return { ...sent, ok: false, reason: "outside_window_or_failed" };
  }

  if (params.failed || !isTemplatesEnabled()) {
    return { ...AUTO_LABEL_NOTIFY_FAIL, text };
  }

  const approved = await lookupApprovedTemplate({
    supabase: params.supabase,
    key: "seller_order_cancelled",
    language: lang,
    businessId: params.businessId,
  });
  if (!approved) return { ...AUTO_LABEL_NOTIFY_FAIL, text };

  const sent = await notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller buyer cancel",
    template: {
      key: "seller_order_cancelled",
      variables: {
        orderRef: params.orderRef,
        amount: params.amountLabel,
        url,
      },
    },
  });
  if (sent.ok) return sent;
  return { ...sent, ok: false, reason: "outside_window_or_failed" };
}

/**
 * WhatsApp the seller the day before an unpacked order would be auto-cancelled.
 * Inside the 24h window: free-form. Outside: seller_autocancel_warning only
 * once approved. Never uses seller_needs_attention.
 */
export async function notifySellerOfAutoCancelWarning(params: {
  businessId: string;
  orderRef: string;
  packByDate: string;
  text: string;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const text = params.text;
  const { data: business, error } = await params.supabase
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", params.businessId)
    .maybeSingle();
  if (error) {
    return {
      attempted: true,
      ok: false,
      error: error.message,
      reason: "outside_window_or_failed",
      text,
    };
  }
  const sellerPhone = business?.seller_whatsapp_phone_e164?.trim();
  if (!sellerPhone) {
    return {
      attempted: false,
      ok: false,
      error: "no_seller_whatsapp_phone_e164",
      reason: "outside_window_or_failed",
      text,
    };
  }

  const lang = await resolveSellerNoticeLang(
    params.supabase,
    params.businessId,
  );

  const { data: customer } = await params.supabase
    .from("customers")
    .select("last_customer_message_at")
    .eq("business_id", params.businessId)
    .eq("phone_e164", sellerPhone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null) ?? null,
  });

  if (inWindow) {
    const sent = await notifySeller({
      businessId: params.businessId,
      text,
      supabase: params.supabase,
      label: "seller auto-cancel warning",
    });
    if (sent.ok) return sent;
    return { ...sent, ok: false, reason: "outside_window_or_failed" };
  }

  if (!isTemplatesEnabled()) {
    return { ...AUTO_LABEL_NOTIFY_FAIL, text };
  }

  const approved = await lookupApprovedTemplate({
    supabase: params.supabase,
    key: "seller_autocancel_warning",
    language: lang,
    businessId: params.businessId,
  });
  if (!approved) return { ...AUTO_LABEL_NOTIFY_FAIL, text };

  const sent = await notifySeller({
    businessId: params.businessId,
    text,
    supabase: params.supabase,
    label: "seller auto-cancel warning",
    template: {
      key: "seller_autocancel_warning",
      variables: {
        orderRef: params.orderRef,
        packByDate: params.packByDate,
      },
    },
  });
  if (sent.ok) return sent;
  return { ...sent, ok: false, reason: "outside_window_or_failed" };
}

/**
 * WhatsApp the seller when a buyer requests a return.
 */
export async function notifySellerOfReturnRequest(params: {
  businessId: string;
  orderRef: string;
  reasonLabel: string;
  detail?: string | null;
  supabase: SupabaseClient;
}): Promise<SellerNotifyResult> {
  const lines = [
    `Return requested for ${params.orderRef}`,
    `Reason: ${params.reasonLabel}`,
  ];
  if (params.detail?.trim()) {
    lines.push(`Details: ${params.detail.trim()}`);
  }
  lines.push("", "Review it in your dashboard to approve or decline.");
  return notifySeller({
    businessId: params.businessId,
    text: lines.join("\n"),
    supabase: params.supabase,
    label: "seller return request",
    template: {
      key: "seller_needs_attention",
      variables: {
        buyer: "buyer",
        ref: params.orderRef,
      },
    },
  });
}

async function notifySeller(params: {
  businessId: string;
  text: string;
  supabase: SupabaseClient;
  label: string;
  template?: { key: string; variables: Record<string, string> };
}): Promise<SellerNotifyResult> {
  const { data: business, error } = await params.supabase
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", params.businessId)
    .maybeSingle();

  if (error) {
    console.error(`[support] ${params.label} phone lookup failed`, {
      businessId: params.businessId,
      error: error.message,
    });
    return { attempted: true, ok: false, error: error.message, text: params.text };
  }

  const sellerPhone = business?.seller_whatsapp_phone_e164?.trim();
  if (!sellerPhone) {
    console.warn(`[support] ${params.label} skipped — no seller_whatsapp_phone_e164`, {
      businessId: params.businessId,
    });
    return {
      attempted: false,
      ok: false,
      error: "no_seller_whatsapp_phone_e164",
      text: params.text,
    };
  }

  try {
    const sellerLang = await getBusinessSellerLanguage(
      params.supabase,
      params.businessId,
    );
    const sent = await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: sellerPhone,
      text: params.text,
      supabase: params.supabase,
      audience: "seller",
      templateLanguage: sellerLang,
      template: params.template,
    });
    return {
      attempted: true,
      ok: true,
      messageId: sent.messageId,
      text: params.text,
    };
  } catch (error) {
    // Failed outbound is already persisted by sendWhatsAppMessage.
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[support] ${params.label} send failed`, {
      businessId: params.businessId,
      to: sellerPhone,
      error: message,
    });
    return {
      attempted: true,
      ok: false,
      error: message,
      text: params.text,
    };
  }
}
