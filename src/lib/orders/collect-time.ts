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

const PLACE_PROPOSAL =
  /(?<![\p{L}\p{N}_])(?:my place|my home|at my|chez moi|chez nous|near|station|meet at|meet|rendez-vous|retrouver|devant|près de|pres de|à la gare|a la gare)(?![\p{L}\p{N}_])/iu;

/** True when the buyer message looks like a collection place suggestion. */
export function looksLikeCollectionPlace(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return PLACE_PROPOSAL.test(trimmed);
}

export function agreedCollectText(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > COLLECT_PROPOSED_TEXT_MAX) return null;
  return trimmed;
}

export function proposedCollectText(text: string): string {
  return text.trim().slice(0, COLLECT_PROPOSED_TEXT_MAX);
}

function withTrackingLink(
  text: string,
  lang: string | null | undefined,
  url?: string,
): string {
  return url ? `${text}\n${t("dispatch.track_order", lang, { url })}` : text;
}

export function collectProposalAckText(
  lang: string | null | undefined,
  url?: string,
): string {
  return withTrackingLink(t("collect.proposal_ack", lang), lang, url);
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
  url?: string;
}): string {
  return withTrackingLink(
    t("collect.proposal_confirmed_buyer", params.lang, {
      ref: params.orderRef,
      text: params.text,
    }),
    params.lang,
    params.url,
  );
}
