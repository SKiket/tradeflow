import { resolveLang, type SupportedLang } from "@/lib/i18n";

export type QuotesCopy = {
  navLabel: string;
  title: string;
  newQuote: string;
  empty: string;
  draft: string;
  sent: string;
  booked: string;
  declined: string;
  expired: string;
  voided: string;
  cancelled: string;
  customer: string;
  total: string;
  validUntil: string;
  status: string;
  saveDraft: string;
  send: string;
  resend: string;
  copyLink: string;
  copied: string;
  revise: string;
  voidQuote: string;
  titleLabel: string;
  notes: string;
  duration: string;
  deposit: string;
  depositNone: string;
  depositFixed: string;
  depositPercent: string;
  validity: string;
  days: (n: number) => string;
  lineDescription: string;
  qty: string;
  unitPrice: string;
  addLine: string;
  remove: string;
  dueNow: string;
  pickCustomer: string;
  newCustomer: string;
  name: string;
  phone: string;
  language: string;
  notDelivered: string;
  readOnly: string;
  viewBooking: string;
  back: string;
  saved: string;
  quoteValidity: string;
  settingsSaved: string;
};

const COPY: Record<SupportedLang, QuotesCopy> = {
  en: {
    navLabel: "Quotes",
    title: "Quotes",
    newQuote: "New quote",
    empty: "No quotes yet.",
    draft: "Draft",
    sent: "Sent",
    booked: "Booked",
    declined: "Declined",
    expired: "Expired",
    voided: "Void",
    cancelled: "Cancelled",
    customer: "Customer",
    total: "Total",
    validUntil: "Valid until",
    status: "Status",
    saveDraft: "Save draft",
    send: "Send",
    resend: "Resend",
    copyLink: "Copy link",
    copied: "Link copied",
    revise: "Revise",
    voidQuote: "Void",
    titleLabel: "Job title",
    notes: "Notes",
    duration: "Job duration (minutes)",
    deposit: "Deposit",
    depositNone: "None",
    depositFixed: "Fixed £",
    depositPercent: "Percent",
    validity: "Valid for",
    days: (n) => `${n} days`,
    lineDescription: "Description",
    qty: "Qty",
    unitPrice: "Unit price £",
    addLine: "Add line",
    remove: "Remove",
    dueNow: "Due now",
    pickCustomer: "Existing customer",
    newCustomer: "New customer",
    name: "Name",
    phone: "Phone",
    language: "Customer language",
    notDelivered: "Not delivered by WhatsApp - copy the link instead",
    readOnly: "This quote is booked and cannot be edited.",
    viewBooking: "Open booking",
    back: "Back to quotes",
    saved: "Saved",
    quoteValidity: "Quote validity",
    settingsSaved: "Settings saved",
  },
  fr: {
    navLabel: "Devis",
    title: "Devis",
    newQuote: "Nouveau devis",
    empty: "Aucun devis pour le moment.",
    draft: "Brouillon",
    sent: "Envoyé",
    booked: "Réservé",
    declined: "Refusé",
    expired: "Expiré",
    voided: "Annulé",
    cancelled: "Annulé",
    customer: "Client",
    total: "Total",
    validUntil: "Valable jusqu'au",
    status: "Statut",
    saveDraft: "Enregistrer le brouillon",
    send: "Envoyer",
    resend: "Renvoyer",
    copyLink: "Copier le lien",
    copied: "Lien copié",
    revise: "Réviser",
    voidQuote: "Annuler",
    titleLabel: "Titre du travail",
    notes: "Notes",
    duration: "Durée du travail (minutes)",
    deposit: "Acompte",
    depositNone: "Aucun",
    depositFixed: "Montant fixe £",
    depositPercent: "Pourcentage",
    validity: "Valable",
    days: (n) => `${n} jours`,
    lineDescription: "Description",
    qty: "Qté",
    unitPrice: "Prix unitaire £",
    addLine: "Ajouter une ligne",
    remove: "Retirer",
    dueNow: "À payer maintenant",
    pickCustomer: "Client existant",
    newCustomer: "Nouveau client",
    name: "Nom",
    phone: "Téléphone",
    language: "Langue du client",
    notDelivered: "Non livré par WhatsApp - copiez le lien à la place",
    readOnly: "Ce devis est réservé et ne peut plus être modifié.",
    viewBooking: "Ouvrir la réservation",
    back: "Retour aux devis",
    saved: "Enregistré",
    quoteValidity: "Validité des devis",
    settingsSaved: "Réglages enregistrés",
  },
};

export function quotesCopy(lang: string | null | undefined): QuotesCopy {
  return COPY[resolveLang(lang)];
}

export function quoteStatusLabel(status: string, lang: string | null | undefined): string {
  const copy = quotesCopy(lang);
  if (status === "draft") return copy.draft;
  if (status === "sent") return copy.sent;
  if (status === "booked") return copy.booked;
  if (status === "declined") return copy.declined;
  if (status === "expired") return copy.expired;
  if (status === "void") return copy.voided;
  if (status === "cancelled") return copy.cancelled;
  return status;
}
