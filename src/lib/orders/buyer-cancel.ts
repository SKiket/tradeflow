/**
 * Buyer late-cancel keywords and eligibility (Step 34b-3c-1).
 * Pure helpers — no I/O.
 */
import { ORDER_STATUS } from "@/lib/orders/status";

export const CANCEL_CONFIRM_WINDOW_MS = 24 * 60 * 60 * 1000;

export type BuyerCancelOrder = {
  status?: string | null;
  delivery_method?: string | null;
  deleted_at?: string | null;
  dispatch_by?: string | null;
  hasOpenDispute?: boolean;
};

const ORDER_REF_RE = /^tf-[a-z0-9]+$/i;

/** Trim, lowercase, strip accents and punctuation (keep hyphens), collapse spaces. */
export function normaliseBuyerCancelText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/-+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export type ParsedCancelKeyword = {
  matched: true;
  orderRef: string | null;
};

const CANCEL_KEYWORD_RE =
  /^(cancel(?: order)?|annuler(?: la commande)?)(?: (tf-[a-z0-9]+))?$/;

export function parseCancelKeyword(text: string): ParsedCancelKeyword | null {
  const normalised = normaliseBuyerCancelText(text);
  const match = CANCEL_KEYWORD_RE.exec(normalised);
  if (!match) return null;
  const rawRef = match[2] ?? null;
  return {
    matched: true,
    orderRef: rawRef ? rawRef.toUpperCase() : null,
  };
}

export function isConfirmKeyword(text: string): boolean {
  const normalised = normaliseBuyerCancelText(text);
  return normalised === "confirm" || normalised === "confirmer";
}

/**
 * PAID delivery, not dispatched, not deleted, no open dispute, and late
 * (dispatch_by before today in Europe/London). Collect / unpaid / refunded
 * / dispatched never qualify.
 */
export function isCancellableByBuyer(
  order: BuyerCancelOrder,
  todayYmd: string,
): boolean {
  if (order.hasOpenDispute) return false;
  const due =
    typeof order.dispatch_by === "string" && order.dispatch_by.trim()
      ? order.dispatch_by.slice(0, 10)
      : null;
  return (
    order.status === ORDER_STATUS.PAID &&
    order.delivery_method === "delivery" &&
    order.deleted_at == null &&
    due != null &&
    due < todayYmd
  );
}

export function isOrderRefToken(value: string): boolean {
  return ORDER_REF_RE.test(value.trim());
}

export function formatBuyerPaidAmount(pence: number): string {
  return `£${(Math.max(0, pence) / 100).toFixed(2)}`;
}

export function step1CancelPrompt(params: {
  lang: "en" | "fr";
  orderRef: string;
  totalLabel: string;
}): string {
  if (params.lang === "fr") {
    return `Vous avez demandé l'annulation de la commande ${params.orderRef} (${params.totalLabel}, livraison comprise). Répondez CONFIRMER pour l'annuler et recevoir un remboursement intégral, ou ignorez ce message pour conserver votre commande.`;
  }
  return `You asked to cancel order ${params.orderRef} (${params.totalLabel} incl. delivery). Reply CONFIRM to cancel it and receive a full refund, or ignore this message to keep your order.`;
}

export function cancelAckText(params: {
  lang: "en" | "fr";
  orderRef: string;
  amountLabel: string;
}): string {
  if (params.lang === "fr") {
    return `La commande ${params.orderRef} est annulée. Votre remboursement de ${params.amountLabel} est en route et peut prendre 5 à 10 jours ouvrés pour apparaître.`;
  }
  return `Order ${params.orderRef} is cancelled. Your refund of ${params.amountLabel} is on its way and can take 5 to 10 working days to appear.`;
}

export function severalLateOrdersText(params: {
  lang: "en" | "fr";
  orderRefs: string[];
}): string {
  const list = params.orderRefs.join(", ");
  const example = params.orderRefs[0] ?? "TF-ABC123";
  if (params.lang === "fr") {
    return `Vous avez plusieurs commandes en retard qui peuvent être annulées : ${list}. Envoyez ANNULER suivi de la référence, par exemple ANNULER ${example}.`;
  }
  return `You have more than one late order that can be cancelled: ${list}. Send CANCEL followed by the order reference, for example CANCEL ${example}.`;
}

export function tryAgainInAMinuteText(lang: "en" | "fr"): string {
  return lang === "fr"
    ? "Veuillez réessayer dans une minute."
    : "Please try again in a minute.";
}

export function couldNotCancelText(lang: "en" | "fr"): string {
  return lang === "fr"
    ? "Nous n'avons pas pu l'annuler pour le moment."
    : "We could not cancel it right now.";
}

export function alreadyDispatchedText(params: {
  lang: "en" | "fr";
  orderRef: string;
}): string {
  if (params.lang === "fr") {
    return `La commande ${params.orderRef} a déjà été envoyée et ne peut pas être annulée ici.`;
  }
  return `Order ${params.orderRef} has already been dispatched and cannot be cancelled here.`;
}

export function lateNoticeCancelSentence(lang: "en" | "fr"): string {
  return lang === "fr"
    ? "Si vous préférez annuler et être remboursé intégralement, répondez ANNULER."
    : "If you would rather cancel and be refunded in full, reply CANCEL.";
}

export function trackingCancelSentence(lang: "en" | "fr"): string {
  return lang === "fr"
    ? "Pour annuler et être remboursé, répondez ANNULER au magasin sur WhatsApp."
    : "To cancel and be refunded, reply CANCEL to the shop on WhatsApp.";
}
