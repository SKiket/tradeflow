export function cancellationPolicyLine(
  freeCancelHours: number,
  lang: "en" | "fr" = "en",
): string {
  const hours = Math.max(0, Math.trunc(Number(freeCancelHours) || 0));
  if (hours <= 0) {
    return lang === "fr" ? "Pas d'annulation gratuite." : "No free cancellation.";
  }
  if (lang === "fr") {
    return `Annulation gratuite jusqu'à ${hours} heures avant. Ensuite, votre paiement n'est pas remboursé.`;
  }
  return `Free cancellation up to ${hours} hours before. After that your payment is not refunded.`;
}

export function buyerCancelWarning(input: {
  refundPence: number;
  paidPence: number;
  freeCancelHours: number;
  lang?: "en" | "fr";
}): string {
  const lang = input.lang ?? "en";
  const paid = formatGbp(input.paidPence, lang);
  const refund = formatGbp(input.refundPence, lang);
  if (input.refundPence > 0) {
    return lang === "fr"
      ? `Vous serez remboursé de ${refund} en totalité.`
      : `You will be refunded ${refund} in full.`;
  }
  if (input.paidPence <= 0) {
    return lang === "fr"
      ? "Aucun paiement en ligne n'est à rembourser."
      : "There is no online payment to refund.";
  }
  const hours = Math.max(0, Math.trunc(Number(input.freeCancelHours) || 0));
  if (hours <= 0) {
    return lang === "fr"
      ? `Il n'y a pas d'annulation gratuite, donc votre paiement de ${paid} n'est pas remboursé.`
      : `There is no free cancellation, so your payment of ${paid} is not refunded.`;
  }
  return lang === "fr"
    ? `Nous sommes à moins de ${hours} heures de votre rendez-vous, donc votre paiement de ${paid} n'est pas remboursé.`
    : `This is within ${hours} hours of your appointment, so your payment of ${paid} is not refunded.`;
}

function formatGbp(pence: number, lang: "en" | "fr"): string {
  return new Intl.NumberFormat(lang === "fr" ? "fr-GB" : "en-GB", {
    style: "currency",
    currency: "GBP",
  }).format(Math.max(0, pence) / 100);
}
