export type QuoteBuyerCopy = {
  accept: string;
  decline: string;
  declineConfirm: string;
  total: string;
  dueNow: string;
  balance: string;
  validUntil: string;
  notes: string;
  expired: string;
  declined: string;
  booked: string;
  cancelled: string;
  replaced: string;
  openNew: string;
  unavailable: string;
  qty: string;
  working: string;
};

export function quoteBuyerCopy(lang: "en" | "fr"): QuoteBuyerCopy {
  if (lang === "fr") {
    return {
      accept: "Accepter",
      decline: "Refuser",
      declineConfirm: "Refuser ce devis ?",
      total: "Total",
      dueNow: "À payer maintenant",
      balance: "Reste à payer",
      validUntil: "Valable jusqu'au",
      notes: "Notes",
      expired: "Ce devis a expiré.",
      declined: "Ce devis a été refusé.",
      booked: "Ce devis est déjà réservé.",
      cancelled: "Ce devis a été annulé.",
      replaced: "Ce devis a été remplacé.",
      openNew: "Voir le nouveau devis",
      unavailable: "La réservation n'est pas disponible pour le moment.",
      qty: "Qté",
      working: "Veuillez patienter…",
    };
  }
  return {
    accept: "Accept",
    decline: "Decline",
    declineConfirm: "Decline this quote?",
    total: "Total",
    dueNow: "Due now",
    balance: "Balance",
    validUntil: "Valid until",
    notes: "Notes",
    expired: "This quote has expired.",
    declined: "This quote was declined.",
    booked: "This quote is already booked.",
    cancelled: "This quote was cancelled.",
    replaced: "This quote has been replaced.",
    openNew: "View the new quote",
    unavailable: "Booking is not available right now.",
    qty: "Qty",
    working: "Please wait…",
  };
}
