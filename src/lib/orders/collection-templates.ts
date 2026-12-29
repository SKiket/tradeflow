import type { SupabaseClient } from "@supabase/supabase-js";

import type { WhatsAppTemplateParam } from "@/lib/channels/send/twilio-whatsapp";
import { lookupApprovedTemplate } from "@/lib/channels/templates/lookup";
import { resolveLang } from "@/lib/i18n";

/** Uses the _link template only when approved in the buyer's language. */
async function preferLinkTemplate(
  supabase: SupabaseClient,
  businessId: string,
  language: string | null | undefined,
  link: WhatsAppTemplateParam,
  fallback: WhatsAppTemplateParam,
): Promise<WhatsAppTemplateParam> {
  const lang = resolveLang(language);
  try {
    const approved = await lookupApprovedTemplate({
      supabase,
      key: link.key,
      language: lang,
      businessId,
    });
    if (!approved?.twilio_content_sid || approved.language !== lang) {
      return fallback;
    }
  } catch {
    return fallback;
  }
  return link;
}

export function readyForCollectionTemplate(
  supabase: SupabaseClient,
  params: {
    businessId: string;
    lang: string | null | undefined;
    orderRef: string;
    url: string;
  },
): Promise<WhatsAppTemplateParam> {
  return preferLinkTemplate(
    supabase,
    params.businessId,
    params.lang,
    {
      key: "order_ready_for_collection_link",
      variables: { orderRef: params.orderRef, url: params.url },
    },
    {
      key: "order_ready_for_collection",
      variables: { orderRef: params.orderRef },
    },
  );
}

export function collectionReminderTemplate(
  supabase: SupabaseClient,
  params: {
    businessId: string;
    lang: string | null | undefined;
    orderRef: string;
    date: string;
    url: string;
  },
): Promise<WhatsAppTemplateParam> {
  return preferLinkTemplate(
    supabase,
    params.businessId,
    params.lang,
    {
      key: "order_collection_reminder_link",
      variables: { orderRef: params.orderRef, date: params.date, url: params.url },
    },
    {
      key: "order_collection_reminder",
      variables: { ref: params.orderRef, date: params.date },
    },
  );
}
