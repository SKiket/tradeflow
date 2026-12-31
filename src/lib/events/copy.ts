export type EventsCopy = {
  navLabel: string;
  title: string;
  list: string;
  newEvent: string;
  settings: string;
  upcoming: string;
  past: string;
  empty: string;
  draft: string;
  onSale: string;
  cancelled: string;
  soldCapacity: (sold: number, capacity: number) => string;
  save: string;
  edit: string;
  titleLabel: string;
  venue: string;
  description: string;
  startDate: string;
  startTime: string;
  endTime: string;
  ticketTypes: string;
  addType: string;
  remove: string;
  typeName: string;
  price: string;
  quantity: string;
  maxPerOrder: string;
  publish: string;
  unpublish: string;
  cancel: string;
  cancelConfirm: (count: number, total: string) => string;
  retryRefunds: string;
  refundFailed: (count: number) => string;
  cancelDisabled: string;
  attendees: string;
  checkIn: string;
  searchAttendees: string;
  holder: string;
  phone: string;
  type: string;
  ref: string;
  status: string;
  valid: string;
  checkedIn: string;
  refunded: string;
  held: string;
  noAttendees: string;
  checkInTitle: string;
  checkInHint: string;
  checkInSubmit: string;
  welcome: (name: string, type: string) => string;
  alreadyCheckedIn: string;
  notValid: string;
  refundWindow: string;
  refundWindowHint: string;
  refundNever: string;
  hoursBefore: (hours: number) => string;
  enableEvents: string;
  enableHint: string;
  quantityBelowSold: string;
  needTypeAndFuture: string;
  cannotUnpublish: string;
  loadError: string;
  saved: string;
  free: string;
};

const EN: EventsCopy = {
  navLabel: "Events",
  title: "Events",
  list: "All events",
  newEvent: "New event",
  settings: "Settings",
  upcoming: "Upcoming",
  past: "Past",
  empty: "No events yet.",
  draft: "Draft",
  onSale: "On sale",
  cancelled: "Cancelled",
  soldCapacity: (sold, capacity) => `${sold} / ${capacity} sold`,
  save: "Save",
  edit: "Edit",
  titleLabel: "Title",
  venue: "Venue",
  description: "Description",
  startDate: "Start date",
  startTime: "Start time",
  endTime: "End time (optional)",
  ticketTypes: "Ticket types",
  addType: "Add ticket type",
  remove: "Remove",
  typeName: "Name",
  price: "Price (£)",
  quantity: "Quantity",
  maxPerOrder: "Max per order",
  publish: "Publish",
  unpublish: "Unpublish",
  cancel: "Cancel event",
  cancelConfirm: (count, total) =>
    `Cancel this event? ${count} ticket${count === 1 ? "" : "s"} will be refunded or cancelled. Total to refund: ${total}.`,
  retryRefunds: "Retry refunds",
  refundFailed: (count) =>
    `${count} refund${count === 1 ? "" : "s"} failed. Retry to finish them.`,
  cancelDisabled: "Cancel is available once ticket sales are live.",
  attendees: "Attendees",
  checkIn: "Check in",
  searchAttendees: "Search name or ref",
  holder: "Name",
  phone: "Phone",
  type: "Ticket",
  ref: "Ref",
  status: "Status",
  valid: "Valid",
  checkedIn: "Checked in",
  refunded: "Refunded",
  held: "Held",
  noAttendees: "No tickets yet.",
  checkInTitle: "Check in",
  checkInHint: "Type the ticket ref, for example TK-1A2B3C4D.",
  checkInSubmit: "Check in",
  welcome: (name, type) => `Welcome ${name} - ${type}`,
  alreadyCheckedIn: "Already checked in",
  notValid: "Not valid",
  refundWindow: "Ticket refund window",
  refundWindowHint:
    "After this window, buyers cannot refund themselves. Cancelling an event refunds everyone.",
  refundNever: "No buyer refunds",
  hoursBefore: (hours) => `${hours} hours before the event`,
  enableEvents: "Sell event tickets",
  enableHint: "Turn this on to create events and check tickets in at the door.",
  quantityBelowSold: "Quantity cannot go below tickets already sold or held.",
  needTypeAndFuture: "Publish needs at least one ticket type and a future start.",
  cannotUnpublish: "This event already has ticket sales, so it can only be cancelled later.",
  loadError: "Could not load events.",
  saved: "Saved.",
  free: "Free",
};

const FR: EventsCopy = {
  ...EN,
  navLabel: "Événements",
  title: "Événements",
  list: "Tous les événements",
  newEvent: "Nouvel événement",
  settings: "Réglages",
  upcoming: "À venir",
  past: "Passés",
  empty: "Aucun événement pour le moment.",
  draft: "Brouillon",
  onSale: "En vente",
  cancelled: "Annulé",
  soldCapacity: (sold, capacity) => `${sold} / ${capacity} vendus`,
  save: "Enregistrer",
  edit: "Modifier",
  titleLabel: "Titre",
  venue: "Lieu",
  description: "Description",
  startDate: "Date de début",
  startTime: "Heure de début",
  endTime: "Heure de fin (facultatif)",
  ticketTypes: "Types de billets",
  addType: "Ajouter un type",
  remove: "Retirer",
  typeName: "Nom",
  price: "Prix (£)",
  quantity: "Quantité",
  maxPerOrder: "Max par commande",
  publish: "Publier",
  unpublish: "Dépublier",
  cancel: "Annuler l'événement",
  cancelConfirm: (count, total) =>
    `Annuler cet événement ? ${count} billet${count === 1 ? "" : "s"} seront remboursés ou annulés. Total à rembourser : ${total}.`,
  retryRefunds: "Réessayer les remboursements",
  refundFailed: (count) =>
    `${count} remboursement${count === 1 ? "" : "s"} en échec. Réessayez pour les terminer.`,
  cancelDisabled: "L'annulation sera disponible quand la vente de billets sera en ligne.",
  attendees: "Participants",
  checkIn: "Enregistrer l'arrivée",
  searchAttendees: "Chercher un nom ou une réf.",
  holder: "Nom",
  phone: "Téléphone",
  type: "Billet",
  status: "Statut",
  valid: "Valide",
  checkedIn: "Arrivé",
  refunded: "Remboursé",
  held: "Réservé",
  noAttendees: "Aucun billet pour le moment.",
  checkInTitle: "Arrivée",
  checkInHint: "Saisissez la réf. du billet, par exemple TK-1A2B3C4D.",
  checkInSubmit: "Valider",
  welcome: (name, type) => `Bienvenue ${name} - ${type}`,
  alreadyCheckedIn: "Déjà enregistré",
  notValid: "Non valide",
  refundWindow: "Délai de remboursement des billets",
  refundWindowHint:
    "Après ce délai, les acheteurs ne peuvent plus se faire rembourser eux-mêmes. Annuler un événement rembourse tout le monde.",
  refundNever: "Pas de remboursement acheteur",
  hoursBefore: (hours) => `${hours} heures avant l'événement`,
  enableEvents: "Vendre des billets d'événement",
  enableHint: "Activez ceci pour créer des événements et contrôler les billets à l'entrée.",
  quantityBelowSold: "La quantité ne peut pas être inférieure aux billets déjà vendus ou réservés.",
  needTypeAndFuture: "Pour publier, il faut au moins un type de billet et une date future.",
  cannotUnpublish: "Cet événement a déjà des ventes, il pourra seulement être annulé plus tard.",
  loadError: "Impossible de charger les événements.",
  saved: "Enregistré.",
  free: "Gratuit",
};

export function eventsCopy(lang: string | null | undefined): EventsCopy {
  return lang === "fr" ? FR : EN;
}

export function eventStatusLabel(
  status: string,
  lang: string | null | undefined,
): string {
  const copy = eventsCopy(lang);
  if (status === "published") return copy.onSale;
  if (status === "cancelled") return copy.cancelled;
  return copy.draft;
}
