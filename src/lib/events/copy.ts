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
  notFound: string;
  eventCancelled: string;
  wrongEvent: string;
  staleCode: string;
  doorDisabled: string;
  wrongEventOrBusiness: string;
  scanTicket: string;
  stopCamera: string;
  cameraDenied: string;
  cameraMissing: string;
  cameraInsecure: string;
  undoCheckIn: string;
  undoConfirm: string;
  doorLink: string;
  doorLinkOn: string;
  doorLinkNew: string;
  doorLinkOff: string;
  doorLinkCopy: string;
  doorLinkCopied: string;
  doorLinkWarning: string;
  doorLinkOffHint: string;
  doorInactive: string;
  doorCount: (checkedIn: number, total: number) => string;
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
  checkInHint: "Scan the ticket, or type the ref, for example TK-1A2B3C4D.",
  checkInSubmit: "Check in",
  welcome: (name, type) => `Welcome ${name} - ${type}`,
  alreadyCheckedIn: "Already checked in",
  notValid: "Not valid",
  notFound: "Ticket not found",
  eventCancelled: "This event was cancelled",
  wrongEvent: "This ticket is for a different event",
  staleCode: "This ticket was transferred. Ask the holder to open their latest ticket link.",
  doorDisabled: "This door link is switched off",
  wrongEventOrBusiness: "Could not check this ticket in",
  scanTicket: "Scan ticket",
  stopCamera: "Stop camera",
  cameraDenied: "Camera permission was denied. Type the ticket ref instead.",
  cameraMissing: "No camera was found. Type the ticket ref instead.",
  cameraInsecure: "Camera needs a secure connection. Type the ticket ref instead.",
  undoCheckIn: "Undo check-in",
  undoConfirm: "Undo this check-in? The ticket will be valid again.",
  doorLink: "Door link",
  doorLinkOn: "Turn on",
  doorLinkNew: "Make a new link",
  doorLinkOff: "Turn off",
  doorLinkCopy: "Copy link",
  doorLinkCopied: "Copied",
  doorLinkWarning:
    "Anyone with this link can check tickets in for this event only. Turn it off after the event.",
  doorLinkOffHint: "The door link is off.",
  doorInactive: "This door link isn't active",
  doorCount: (checkedIn, total) => `Checked in ${checkedIn} of ${total}`,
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
  checkInHint: "Scannez le billet, ou saisissez la réf., par exemple TK-1A2B3C4D.",
  checkInSubmit: "Valider",
  welcome: (name, type) => `Bienvenue ${name} - ${type}`,
  alreadyCheckedIn: "Déjà enregistré",
  notValid: "Non valide",
  notFound: "Billet introuvable",
  eventCancelled: "Cet événement a été annulé",
  wrongEvent: "Ce billet est pour un autre événement",
  staleCode:
    "Ce billet a été transféré. Demandez au détenteur d'ouvrir son dernier lien de billet.",
  doorDisabled: "Ce lien d'entrée est désactivé",
  wrongEventOrBusiness: "Impossible d'enregistrer ce billet",
  scanTicket: "Scanner le billet",
  stopCamera: "Arrêter la caméra",
  cameraDenied: "L'accès à la caméra a été refusé. Saisissez la réf. du billet.",
  cameraMissing: "Aucune caméra trouvée. Saisissez la réf. du billet.",
  cameraInsecure: "La caméra nécessite une connexion sécurisée. Saisissez la réf. du billet.",
  undoCheckIn: "Annuler l'arrivée",
  undoConfirm: "Annuler cette arrivée ? Le billet redeviendra valide.",
  doorLink: "Lien d'entrée",
  doorLinkOn: "Activer",
  doorLinkNew: "Créer un nouveau lien",
  doorLinkOff: "Désactiver",
  doorLinkCopy: "Copier le lien",
  doorLinkCopied: "Copié",
  doorLinkWarning:
    "Toute personne avec ce lien peut enregistrer les billets de cet événement seulement. Désactivez-le après l'événement.",
  doorLinkOffHint: "Le lien d'entrée est désactivé.",
  doorInactive: "Ce lien d'entrée n'est pas actif",
  doorCount: (checkedIn, total) => `Arrivés ${checkedIn} sur ${total}`,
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

export function checkInResultMessage(
  copy: EventsCopy,
  result: string,
  holderName: string | null,
  typeName: string | null,
): string {
  if (result === "ok") return copy.welcome(holderName || "guest", typeName || "");
  if (result === "already_checked_in") return copy.alreadyCheckedIn;
  if (result === "not_valid") return copy.notValid;
  if (result === "event_cancelled") return copy.eventCancelled;
  if (result === "wrong_event") {
    return holderName ? `${copy.wrongEvent} · ${holderName}` : copy.wrongEvent;
  }
  if (result === "stale_code") return copy.staleCode;
  if (result === "not_found") return copy.notFound;
  if (result === "door_disabled") return copy.doorDisabled;
  if (result === "wrong_event_or_business") return copy.wrongEventOrBusiness;
  return copy.notValid;
}

export function checkInResultTone(
  result: string,
): "ok" | "already" | "bad" {
  if (result === "ok") return "ok";
  if (result === "already_checked_in") return "already";
  return "bad";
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
