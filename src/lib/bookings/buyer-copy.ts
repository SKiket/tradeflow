import { resolveLang, type SupportedLang } from "@/lib/i18n";

export type BuyerBookingCopy = {
  book: string;
  bookingUnavailable: string;
  title: string;
  pickService: string;
  minutes: (n: number) => string;
  payNow: (amount: string) => string;
  pickDate: string;
  pickTime: string;
  timesIn: (tz: string) => string;
  yourDetails: string;
  name: string;
  phone: string;
  phoneHint: string;
  note: string;
  noteHint: string;
  summary: string;
  dueNow: string;
  balanceAtAppointment: (amount: string) => string;
  changeOrCancel: string;
  manageBooking: string;
  cancelBooking: string;
  confirmCancel: string;
  keepBooking: string;
  cancelledTitle: string;
  refunded: (amount: string) => string;
  noRefund: string;
  cannotCancel: string;
  payToConfirm: (amount: string) => string;
  confirmBooking: string;
  working: string;
  cancelledReturn: string;
  slotTaken: string;
  youreBooked: string;
  paymentProcessing: string;
  paymentPending: string;
  paid: string;
  balance: string;
  bookingRef: string;
  backToShop: string;
  noDates: string;
  loadError: string;
  nameRequired: string;
  pickSlotFirst: string;
};

const COPY: Record<SupportedLang, BuyerBookingCopy> = {
  en: {
    book: "Book",
    bookingUnavailable: "Booking is not available right now.",
    title: "Book an appointment",
    pickService: "Choose a service",
    minutes: (n) => `${n} min`,
    payNow: (amount) => `Pay now ${amount}`,
    pickDate: "Choose a date",
    pickTime: "Choose a time",
    timesIn: (tz) => `Times are in ${tz}`,
    yourDetails: "Your details",
    name: "Name",
    phone: "Mobile phone",
    phoneHint: "UK numbers can start with 07.",
    note: "Note (optional)",
    noteHint: "Up to 300 characters.",
    summary: "Summary",
    dueNow: "Due now",
    balanceAtAppointment: (amount) => `Balance ${amount} to pay at the appointment`,
    changeOrCancel: "To change or cancel, contact the shop.",
    manageBooking: "Manage booking",
    cancelBooking: "Cancel booking",
    confirmCancel: "Confirm cancellation",
    keepBooking: "Keep booking",
    cancelledTitle: "Booking cancelled",
    refunded: (amount) => `Refunded ${amount}`,
    noRefund: "No refund due",
    cannotCancel: "This booking can no longer be cancelled here.",
    payToConfirm: (amount) => `Pay ${amount} to confirm`,
    confirmBooking: "Confirm booking",
    working: "Please wait…",
    cancelledReturn: "Payment was cancelled. Your time is held for a little while if you want to try again.",
    slotTaken: "That time was just taken, please pick another",
    youreBooked: "You're booked",
    paymentProcessing: "Payment processing…",
    paymentPending: "If you have paid, the shop will confirm shortly. You can close this page.",
    paid: "Paid",
    balance: "Balance",
    bookingRef: "Booking reference",
    backToShop: "Back to shop",
    noDates: "No free times in the next few weeks. Please contact the shop.",
    loadError: "Could not load booking times. Please try again.",
    nameRequired: "Enter your name.",
    pickSlotFirst: "Choose a service, date and time first.",
  },
  fr: {
    book: "Réserver",
    bookingUnavailable: "La réservation n'est pas disponible pour le moment.",
    title: "Prendre rendez-vous",
    pickService: "Choisissez une prestation",
    minutes: (n) => `${n} min`,
    payNow: (amount) => `À payer maintenant ${amount}`,
    pickDate: "Choisissez une date",
    pickTime: "Choisissez une heure",
    timesIn: (tz) => `Les heures sont en ${tz}`,
    yourDetails: "Vos coordonnées",
    name: "Nom",
    phone: "Téléphone mobile",
    phoneHint: "Les numéros britanniques peuvent commencer par 07.",
    note: "Note (facultatif)",
    noteHint: "300 caractères maximum.",
    summary: "Récapitulatif",
    dueNow: "À payer maintenant",
    balanceAtAppointment: (amount) => `Solde de ${amount} à régler au rendez-vous`,
    changeOrCancel: "Pour modifier ou annuler, contactez le salon.",
    manageBooking: "Gérer la réservation",
    cancelBooking: "Annuler la réservation",
    confirmCancel: "Confirmer l'annulation",
    keepBooking: "Garder la réservation",
    cancelledTitle: "Réservation annulée",
    refunded: (amount) => `Remboursé ${amount}`,
    noRefund: "Aucun remboursement dû",
    cannotCancel: "Cette réservation ne peut plus être annulée ici.",
    payToConfirm: (amount) => `Payer ${amount} pour confirmer`,
    confirmBooking: "Confirmer la réservation",
    working: "Veuillez patienter…",
    cancelledReturn: "Le paiement a été annulé. Votre créneau est encore retenu un moment si vous voulez réessayer.",
    slotTaken: "Ce créneau vient d'être pris, veuillez en choisir un autre",
    youreBooked: "C'est réservé",
    paymentProcessing: "Paiement en cours…",
    paymentPending: "Si vous avez payé, le salon confirmera sous peu. Vous pouvez fermer cette page.",
    paid: "Payé",
    balance: "Solde",
    bookingRef: "Référence de réservation",
    backToShop: "Retour à la boutique",
    noDates: "Aucun créneau libre dans les prochaines semaines. Contactez le salon.",
    loadError: "Impossible de charger les horaires. Réessayez.",
    nameRequired: "Indiquez votre nom.",
    pickSlotFirst: "Choisissez d'abord une prestation, une date et une heure.",
  },
};

export function buyerBookingCopy(lang: string | null | undefined): BuyerBookingCopy {
  return COPY[resolveLang(lang)];
}
