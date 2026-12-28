import { t } from "@/lib/i18n";

export const COLLECT_PROPOSED_TEXT_MAX = 300;

const TIME_PROPOSAL =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|today|tomorrow|aujourd['’]?hui|demain|matin|apres-midi|après-midi)\b|\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|(?:^|[^\w])(?:à\s*)?\d{1,2}\s*h(?:\s*\d{2})?\b/i;

/** True when the buyer message looks like a collection day or time. */
export function looksLikeCollectionTime(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return TIME_PROPOSAL.test(trimmed);
}

export function proposedCollectText(text: string): string {
  return text.trim().slice(0, COLLECT_PROPOSED_TEXT_MAX);
}

export function collectProposalAckText(lang: string | null | undefined): string {
  return t("collect.proposal_ack", lang);
}

export function collectProposalSellerText(params: {
  lang: string | null | undefined;
  orderRef: string;
  text: string;
  url: string;
}): string {
  return t("collect.proposal_seller", params.lang, {
    ref: params.orderRef,
    text: params.text,
    url: params.url,
  });
}

export function collectConfirmedBuyerText(params: {
  lang: string | null | undefined;
  orderRef: string;
  text: string;
}): string {
  return t("collect.proposal_confirmed_buyer", params.lang, {
    ref: params.orderRef,
    text: params.text,
  });
}
