export type TicketBuyerCopy = {
  events: string;
  backToShop: string;
  backToEvents: string;
  soldOut: string;
  remaining: (count: number) => string;
  quantity: string;
  total: string;
  name: string;
  phone: string;
  email: string;
  language: string;
  buy: string;
  free: string;
  loadError: string;
  soldOutError: string;
  tooMany: string;
  eventClosed: string;
  invalidBuyer: string;
  checkoutUnavailable: string;
  yourTickets: string;
  viewTicket: string;
  transfer: string;
  refund: string;
  cancelTicket: string;
  refundUntil: (when: string) => string;
  refundClosed: (shop: string) => string;
  refundFailed: string;
  transferred: string;
  moved: string;
  invalidLink: string;
  newHolder: string;
  confirmTransfer: string;
  transferDone: string;
  notValid: string;
  transferLimit: string;
  valid: string;
  checkedIn: string;
  refunded: string;
  eventCancelled: string;
  cancelled: string;
  held: string;
  confirmed: string;
  pay: string;
  orderRef: string;
};

const EN: TicketBuyerCopy = {
  events: "Events",
  backToShop: "Back to shop",
  backToEvents: "Back to events",
  soldOut: "Sold out",
  remaining: (count) => `${count} left`,
  quantity: "Quantity",
  total: "Total",
  name: "Your name",
  phone: "UK mobile",
  email: "Email (optional)",
  language: "Language",
  buy: "Get tickets",
  free: "Free",
  loadError: "Could not load this page. Please try again.",
  soldOutError: "Those tickets have just sold out. Please choose again.",
  tooMany: "That is more tickets than this order allows.",
  eventClosed: "This event is no longer on sale.",
  invalidBuyer: "Please enter your name and a UK mobile number.",
  checkoutUnavailable: "Tickets cannot be bought right now. Please try again later.",
  yourTickets: "Your tickets",
  viewTicket: "View ticket",
  transfer: "Transfer",
  refund: "Refund",
  cancelTicket: "Cancel ticket",
  refundUntil: (when) => `Free refund until ${when}`,
  refundClosed: (shop) => `Refunds are no longer available online. Contact ${shop}.`,
  refundFailed: "The refund could not be completed. Please try again or contact the shop.",
  transferred: "This ticket has moved to someone else",
  moved: "This ticket has moved to someone else",
  invalidLink: "This ticket link is not valid.",
  newHolder: "New holder name",
  confirmTransfer: "Transfer ticket",
  transferDone: "The ticket has been transferred.",
  notValid: "This ticket cannot be transferred.",
  transferLimit: "This ticket has already been transferred the maximum number of times.",
  valid: "Valid",
  checkedIn: "Checked in",
  refunded: "Refunded",
  eventCancelled: "Event cancelled",
  cancelled: "Cancelled",
  held: "Reserved",
  confirmed: "Your tickets are confirmed.",
  pay: "Pay",
  orderRef: "Order",
};

const FR: TicketBuyerCopy = {
  ...EN,
  events: "Événements",
  backToShop: "Retour à la boutique",
  backToEvents: "Retour aux événements",
  soldOut: "Complet",
  remaining: (count) => `${count} restant${count === 1 ? "" : "s"}`,
  quantity: "Quantité",
  total: "Total",
  name: "Votre nom",
  phone: "Mobile UK",
  email: "E-mail (facultatif)",
  language: "Langue",
  buy: "Obtenir les billets",
  free: "Gratuit",
  loadError: "Impossible de charger cette page. Réessayez.",
  soldOutError: "Ces billets viennent d'être épuisés. Choisissez à nouveau.",
  tooMany: "Cette commande dépasse le nombre de billets autorisé.",
  eventClosed: "Cet événement n'est plus en vente.",
  invalidBuyer: "Indiquez votre nom et un numéro de mobile UK.",
  checkoutUnavailable: "Les billets ne peuvent pas être achetés pour le moment.",
  yourTickets: "Vos billets",
  viewTicket: "Voir le billet",
  transfer: "Transférer",
  refund: "Rembourser",
  cancelTicket: "Annuler le billet",
  refundUntil: (when) => `Remboursement gratuit jusqu'au ${when}`,
  refundClosed: (shop) =>
    `Les remboursements ne sont plus disponibles en ligne. Contactez ${shop}.`,
  refundFailed:
    "Le remboursement n'a pas pu être effectué. Réessayez ou contactez la boutique.",
  transferred: "Ce billet a été transféré à quelqu'un d'autre",
  moved: "Ce billet a été transféré à quelqu'un d'autre",
  invalidLink: "Ce lien de billet n'est pas valide.",
  newHolder: "Nom du nouveau titulaire",
  confirmTransfer: "Transférer le billet",
  transferDone: "Le billet a été transféré.",
  notValid: "Ce billet ne peut pas être transféré.",
  transferLimit: "Ce billet a déjà été transféré le nombre maximum de fois.",
  valid: "Valide",
  checkedIn: "Arrivé",
  refunded: "Remboursé",
  eventCancelled: "Événement annulé",
  cancelled: "Annulé",
  held: "Réservé",
  confirmed: "Vos billets sont confirmés.",
  pay: "Payer",
  orderRef: "Commande",
};

export function ticketBuyerCopy(lang: string | null | undefined): TicketBuyerCopy {
  return lang === "fr" ? FR : EN;
}
