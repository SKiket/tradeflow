import type { SupabaseClient } from "@supabase/supabase-js";

import {
  sendWhatsAppMessage,
  type SendWhatsAppMessageParams,
  type SendWhatsAppMessageResult,
} from "@/lib/channels/send/twilio-whatsapp";
import { isInServiceWindow } from "@/lib/channels/service-window";
import {
  isTemplatesEnabled,
  lookupApprovedTemplate,
} from "@/lib/channels/templates/lookup";
import { getTemplateDefinition } from "@/lib/channels/templates/registry";
import { formatGbpPence } from "@/lib/money/gbp";
import { quoteAccessUrl } from "@/lib/quotes/quote-token";
import { createAdminClient } from "@/lib/supabase/admin";

export type QuoteSend = (
  params: SendWhatsAppMessageParams,
) => Promise<SendWhatsAppMessageResult>;

export type QuoteSendResult = {
  ok: boolean;
  sent: boolean;
  reason: string;
  quoteRef: string;
  link: string;
  notDelivered: boolean;
};

function fillBody(
  body: string,
  values: string[],
): string {
  return values.reduce(
    (text, value, index) => text.replaceAll(`{{${index + 1}}}`, value),
    body,
  );
}

export function renderQuoteSent(input: {
  lang: "en" | "fr";
  shopName: string;
  title: string;
  totalPence: number;
  link: string;
}): { body: string; variables: Record<string, string> } {
  const def = getTemplateDefinition("quote_sent");
  const lang = input.lang;
  const total = formatGbpPence(input.totalPence, lang);
  const variables = {
    shopName: input.shopName,
    title: input.title,
    total,
    link: input.link,
  };
  const template = def?.bodies[lang] ?? "";
  const body = fillBody(template, [
    variables.shopName,
    variables.title,
    variables.total,
    variables.link,
  ]);
  return { body, variables };
}

export async function quoteWhatsAppWouldSend(params: {
  supabase: SupabaseClient;
  businessId: string;
  phone: string;
  language: "en" | "fr";
}): Promise<boolean> {
  const allowed = await canSendQuoteNow(params);
  return allowed.ok;
}

async function canSendQuoteNow(params: {
  supabase: SupabaseClient;
  businessId: string;
  phone: string;
  language: "en" | "fr";
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isTemplatesEnabled()) return { ok: true };
  const { data: customer } = await params.supabase
    .from("customers")
    .select("last_customer_message_at")
    .eq("business_id", params.businessId)
    .eq("phone_e164", params.phone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null | undefined) ?? null,
  });
  if (inWindow) return { ok: true };
  const approved = await lookupApprovedTemplate({
    supabase: params.supabase,
    key: "quote_sent",
    language: params.language,
    businessId: params.businessId,
  });
  if (approved) return { ok: true };
  console.warn("[quote-messages] template not approved, message not sent key=quote_sent");
  return { ok: false, reason: "template_not_approved" };
}

export async function sendQuoteWhatsApp(
  quoteId: string,
  options?: { supabase?: SupabaseClient; send?: QuoteSend; resend?: boolean },
): Promise<QuoteSendResult> {
  const supabase = options?.supabase ?? createAdminClient();
  const send = options?.send ?? sendWhatsAppMessage;

  const { data: quote } = await supabase
    .from("quotes")
    .select(
      "id, business_id, customer_id, quote_ref, status, title, total_pence, buyer_phone_e164, buyer_lang, sent_at, valid_until, created_at, updated_at",
    )
    .eq("id", quoteId)
    .maybeSingle();
  if (!quote) {
    return {
      ok: false,
      sent: false,
      reason: "missing",
      quoteRef: "",
      link: "",
      notDelivered: false,
    };
  }

  const { data: shop } = await supabase
    .from("businesses")
    .select("id, name, slug, quote_valid_days")
    .eq("id", quote.business_id)
    .maybeSingle();
  const slug = (shop?.slug as string | undefined) ?? "";
  const quoteRef = quote.quote_ref as string;
  const link = slug ? quoteAccessUrl(slug, quoteRef) : "";
  const lang = quote.buyer_lang === "fr" ? "fr" : "en";
  const rendered = renderQuoteSent({
    lang,
    shopName: String(shop?.name ?? ""),
    title: String(quote.title),
    totalPence: Number(quote.total_pence),
    link,
  });

  const now = new Date();
  if (quote.status === "draft") {
    const { validDaysFromQuote } = await import("@/lib/quotes/seller-quotes");
    const validDays = validDaysFromQuote(
      {
        valid_until: (quote.valid_until as string | null) ?? null,
        created_at: (quote.created_at as string | null) ?? null,
        updated_at: (quote.updated_at as string | null) ?? null,
      },
      Number(shop?.quote_valid_days ?? 14),
    );
    const validUntil = new Date(now.getTime() + validDays * 24 * 60 * 60 * 1000).toISOString();
    const { data: claimed } = await supabase
      .from("quotes")
      .update({
        status: "sent",
        sent_at: now.toISOString(),
        valid_until: validUntil,
      })
      .eq("id", quoteId)
      .eq("status", "draft")
      .select("id")
      .maybeSingle();
    if (!claimed) {
      const { data: again } = await supabase
        .from("quotes")
        .select("status, quote_ref")
        .eq("id", quoteId)
        .maybeSingle();
      if (again?.status !== "sent") {
        return {
          ok: false,
          sent: false,
          reason: "not_draft",
          quoteRef,
          link,
          notDelivered: false,
        };
      }
    }
  } else if (quote.status !== "sent") {
    return {
      ok: false,
      sent: false,
      reason: "not_sendable",
      quoteRef,
      link,
      notDelivered: false,
    };
  }

  const phone = (quote.buyer_phone_e164 as string | null)?.trim();
  if (!phone) {
    return {
      ok: true,
      sent: false,
      reason: "no_phone",
      quoteRef,
      link,
      notDelivered: true,
    };
  }

  const allowed = await canSendQuoteNow({
    supabase,
    businessId: quote.business_id as string,
    phone,
    language: lang,
  });
  if (!allowed.ok) {
    return {
      ok: true,
      sent: false,
      reason: allowed.reason,
      quoteRef,
      link,
      notDelivered: true,
    };
  }

  try {
    await send({
      businessId: quote.business_id as string,
      toPhoneE164: phone,
      text: rendered.body,
      customerId: (quote.customer_id as string | null) ?? undefined,
      audience: "buyer",
      template: { key: "quote_sent", variables: rendered.variables },
      templateLanguage: lang,
      supabase,
    });
    return {
      ok: true,
      sent: true,
      reason: "sent",
      quoteRef,
      link,
      notDelivered: false,
    };
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (/template|service window/i.test(message)) {
      console.warn("[quote-messages] template not approved, message not sent key=quote_sent");
      return {
        ok: true,
        sent: false,
        reason: "template_not_approved",
        quoteRef,
        link,
        notDelivered: true,
      };
    }
    console.error("[quote-messages] send failed", { error: message });
    return {
      ok: true,
      sent: false,
      reason: "send_failed",
      quoteRef,
      link,
      notDelivered: true,
    };
  }
}
