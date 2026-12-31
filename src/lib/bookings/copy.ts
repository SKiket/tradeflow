import { resolveLang, type SupportedLang } from "@/lib/i18n";

export type BookingsCopy = {
  navLabel: string;
  title: string;
  diary: string;
  services: string;
  hours: string;
  settings: string;
  today: string;
  prev: string;
  next: string;
  newBooking: string;
  noBookings: string;
  addFirstService: string;
  setHours: string;
  checklistTitle: string;
  checklistServices: string;
  checklistHours: string;
  closed: string;
  timeOff: string;
  addService: string;
  editService: string;
  archive: string;
  save: string;
  name: string;
  description: string;
  duration: string;
  buffer: string;
  price: string;
  customerPays: string;
  fullPrice: string;
  deposit: string;
  percentage: string;
  fixed: string;
  paysNow: (now: string, later: string) => string;
  freeForcesFull: string;
  addInterval: string;
  remove: string;
  copyToOthers: string;
  saveHours: string;
  hoursSaved: string;
  addTimeOff: string;
  from: string;
  to: string;
  reason: string;
  upcomingTimeOff: string;
  delete: string;
  overlapWarning: string;
  minNotice: string;
  maxAdvance: string;
  slotStep: string;
  timezone: string;
  hoursLabel: string;
  minutesLabel: string;
  daysLabel: string;
  settingsSaved: string;
  pickService: string;
  pickDate: string;
  pickSlot: string;
  customer: string;
  searchCustomers: string;
  customerName: string;
  customerPhone: string;
  override: string;
  overrideHint: string;
  createBooking: string;
  notes: string;
  markCompleted: string;
  markNoShow: string;
  cancel: string;
  cancelConfirm: string;
  cancelRefundConfirm: (amount: string) => string;
  cancelNoRefund: string;
  noShowConfirm: string;
  cancelledByCustomer: string;
  cancelledByYou: string;
  refundFailed: string;
  retryRefund: string;
  sendConfirmation: string;
  freeCancelWindow: string;
  freeCancelNone: string;
  policyNote: string;
  policyNoteHint: string;
  reschedule: string;
  paidOf: (paid: string, total: string) => string;
  notPaidOnline: string;
  call: string;
  whatsapp: string;
  slotTaken: string;
  loadError: string;
  week: string;
  day: string;
  emptyServices: string;
  emptyHours: string;
  emptyTimeOff: string;
  active: string;
  archived: string;
  enableBookings: string;
  enableHint: string;
  bookingPayment: string;
  useServiceSetting: string;
  alwaysFull: string;
  alwaysDeposit: string;
  upcomingBookings: string;
  emptyUpcoming: string;
  pendingHold: (time: string) => string;
  balanceDue: (amount: string) => string;
  autoRefundBanner: string;
  reversalFailedBanner: string;
  refundFailedBanner: string;
};

const COPY: Record<SupportedLang, BookingsCopy> = {
  en: {
    navLabel: "Bookings",
    title: "Bookings",
    diary: "Diary",
    services: "Services",
    hours: "Hours",
    settings: "Settings",
    today: "Today",
    prev: "Previous",
    next: "Next",
    newBooking: "New booking",
    noBookings: "No bookings this day.",
    addFirstService: "Add your first service",
    setHours: "Set your opening hours",
    checklistTitle: "Get ready to take bookings",
    checklistServices: "Add at least one service",
    checklistHours: "Set your opening hours",
    closed: "Closed",
    timeOff: "Time off",
    addService: "Add service",
    editService: "Edit service",
    archive: "Archive",
    save: "Save",
    name: "Name",
    description: "Description",
    duration: "Duration (minutes)",
    buffer: "Gap after (minutes)",
    price: "Price (£)",
    customerPays: "Customer pays",
    fullPrice: "Full price",
    deposit: "Deposit",
    percentage: "Percentage",
    fixed: "Fixed £",
    paysNow: (now, later) => `Customer pays now: ${now} (balance ${later} on the day)`,
    freeForcesFull: "A free service is paid in full (nothing to take).",
    addInterval: "Add interval",
    remove: "Remove",
    copyToOthers: "Copy to other weekdays",
    saveHours: "Save hours",
    hoursSaved: "Opening hours saved.",
    addTimeOff: "Add time off",
    from: "From",
    to: "To",
    reason: "Reason (optional)",
    upcomingTimeOff: "Upcoming time off",
    delete: "Delete",
    overlapWarning: "This time off overlaps confirmed bookings:",
    minNotice: "Minimum notice",
    maxAdvance: "How far ahead customers can book",
    slotStep: "Slot step",
    timezone: "Shop timezone",
    hoursLabel: "Hours",
    minutesLabel: "Minutes",
    daysLabel: "Days",
    settingsSaved: "Booking settings saved.",
    pickService: "Service",
    pickDate: "Date",
    pickSlot: "Time",
    customer: "Customer",
    searchCustomers: "Search customers",
    customerName: "Name",
    customerPhone: "Phone",
    override: "Override opening hours",
    overrideHint: "Book outside opening hours or time off. Existing bookings still cannot overlap.",
    createBooking: "Create booking",
    notes: "Notes",
    markCompleted: "Mark completed",
    markNoShow: "No-show",
    cancel: "Cancel",
    cancelConfirm: "Cancel this booking? The time will be free again.",
    cancelRefundConfirm: (amount) =>
      `Cancelling refunds ${amount} to the customer in full.`,
    cancelNoRefund: "This booking was not paid online, so nothing will be refunded.",
    noShowConfirm: "The customer's payment stays with you.",
    cancelledByCustomer: "Cancelled by customer",
    cancelledByYou: "Cancelled by you",
    refundFailed: "Refund failed",
    retryRefund: "Retry refund",
    sendConfirmation: "Send confirmation",
    freeCancelWindow: "Free cancellation window",
    freeCancelNone: "None",
    policyNote: "Policy note",
    policyNoteHint: "Optional. Shown with the cancellation policy. Max 300 characters.",
    reschedule: "Reschedule",
    paidOf: (paid, total) => `Paid ${paid} of ${total}`,
    notPaidOnline: "Not paid online",
    call: "Call",
    whatsapp: "WhatsApp",
    slotTaken: "That time was just taken.",
    loadError: "Couldn't load bookings.",
    week: "Week",
    day: "Day",
    emptyServices: "No services yet.",
    emptyHours: "No opening hours yet.",
    emptyTimeOff: "No upcoming time off.",
    active: "Active",
    archived: "Archived",
    enableBookings: "I take bookings / appointments",
    enableHint: "Show the Bookings diary. Turning this off hides Bookings and keeps your data.",
    bookingPayment: "Booking payment",
    useServiceSetting: "Use each service's setting",
    alwaysFull: "Always full",
    alwaysDeposit: "Always deposit",
    upcomingBookings: "Upcoming bookings",
    emptyUpcoming: "No upcoming bookings.",
    pendingHold: (time) => `Pending payment (holding until ${time})`,
    balanceDue: (amount) => `Balance ${amount}`,
    autoRefundBanner:
      "A booking payment arrived after the time was taken. The customer was refunded.",
    reversalFailedBanner:
      "A booking refund went through, but the seller transfer could not be reversed. Check the booking note.",
    refundFailedBanner:
      "A booking cancellation refund failed. Open the booking and retry the refund.",
  },
  fr: {
    navLabel: "Réservations",
    title: "Réservations",
    diary: "Agenda",
    services: "Prestations",
    hours: "Horaires",
    settings: "Réglages",
    today: "Aujourd'hui",
    prev: "Précédent",
    next: "Suivant",
    newBooking: "Nouvelle réservation",
    noBookings: "Aucune réservation ce jour.",
    addFirstService: "Ajoutez votre première prestation",
    setHours: "Indiquez vos horaires",
    checklistTitle: "Préparez les réservations",
    checklistServices: "Ajoutez au moins une prestation",
    checklistHours: "Indiquez vos horaires",
    closed: "Fermé",
    timeOff: "Absence",
    addService: "Ajouter une prestation",
    editService: "Modifier la prestation",
    archive: "Archiver",
    save: "Enregistrer",
    name: "Nom",
    description: "Description",
    duration: "Durée (minutes)",
    buffer: "Pause après (minutes)",
    price: "Prix (£)",
    customerPays: "Le client paie",
    fullPrice: "Prix total",
    deposit: "Acompte",
    percentage: "Pourcentage",
    fixed: "Montant fixe £",
    paysNow: (now, later) => `Le client paie maintenant : ${now} (solde ${later} le jour même)`,
    freeForcesFull: "Une prestation gratuite n'a pas d'acompte.",
    addInterval: "Ajouter un créneau",
    remove: "Retirer",
    copyToOthers: "Copier vers d'autres jours",
    saveHours: "Enregistrer les horaires",
    hoursSaved: "Horaires enregistrés.",
    addTimeOff: "Ajouter une absence",
    from: "Début",
    to: "Fin",
    reason: "Motif (facultatif)",
    upcomingTimeOff: "Absences à venir",
    delete: "Supprimer",
    overlapWarning: "Cette absence chevauche des réservations confirmées :",
    minNotice: "Délai minimum",
    maxAdvance: "Jusqu'à quand les clients peuvent réserver",
    slotStep: "Pas des créneaux",
    timezone: "Fuseau horaire",
    hoursLabel: "Heures",
    minutesLabel: "Minutes",
    daysLabel: "Jours",
    settingsSaved: "Réglages enregistrés.",
    pickService: "Prestation",
    pickDate: "Date",
    pickSlot: "Heure",
    customer: "Client",
    searchCustomers: "Rechercher un client",
    customerName: "Nom",
    customerPhone: "Téléphone",
    override: "Ignorer les horaires",
    overrideHint: "Réserver hors horaires ou pendant une absence. Les réservations existantes ne peuvent toujours pas se chevaucher.",
    createBooking: "Créer la réservation",
    notes: "Notes",
    markCompleted: "Marquer terminé",
    markNoShow: "Absent",
    cancel: "Annuler",
    cancelConfirm: "Annuler cette réservation ? Le créneau sera à nouveau libre.",
    cancelRefundConfirm: (amount) =>
      `L'annulation rembourse ${amount} au client en totalité.`,
    cancelNoRefund: "Cette réservation n'a pas été payée en ligne, donc rien ne sera remboursé.",
    noShowConfirm: "Le paiement du client vous reste.",
    cancelledByCustomer: "Annulé par le client",
    cancelledByYou: "Annulé par vous",
    refundFailed: "Remboursement échoué",
    retryRefund: "Réessayer le remboursement",
    sendConfirmation: "Envoyer la confirmation",
    freeCancelWindow: "Délai d'annulation gratuite",
    freeCancelNone: "Aucun",
    policyNote: "Note de politique",
    policyNoteHint: "Facultatif. Affiché avec la politique d'annulation. 300 caractères maximum.",
    reschedule: "Déplacer",
    paidOf: (paid, total) => `Payé ${paid} sur ${total}`,
    notPaidOnline: "Non payé en ligne",
    call: "Appeler",
    whatsapp: "WhatsApp",
    slotTaken: "Ce créneau vient d'être pris.",
    loadError: "Impossible de charger les réservations.",
    week: "Semaine",
    day: "Jour",
    emptyServices: "Aucune prestation pour le moment.",
    emptyHours: "Aucun horaire pour le moment.",
    emptyTimeOff: "Aucune absence à venir.",
    active: "Active",
    archived: "Archivée",
    enableBookings: "Je prends des réservations / rendez-vous",
    enableHint: "Afficher l'agenda. Désactiver masque Réservations et conserve vos données.",
    bookingPayment: "Paiement des réservations",
    useServiceSetting: "Selon chaque prestation",
    alwaysFull: "Toujours le prix total",
    alwaysDeposit: "Toujours un acompte",
    upcomingBookings: "Réservations à venir",
    emptyUpcoming: "Aucune réservation à venir.",
    pendingHold: (time) => `Paiement en attente (retenu jusqu'à ${time})`,
    balanceDue: (amount) => `Solde ${amount}`,
    autoRefundBanner:
      "Un paiement de réservation est arrivé après que le créneau a été pris. Le client a été remboursé.",
    reversalFailedBanner:
      "Un remboursement de réservation a abouti, mais le virement vendeur n’a pas pu être repris. Vérifiez la note de réservation.",
    refundFailedBanner:
      "Un remboursement d'annulation a échoué. Ouvrez la réservation et réessayez.",
  },
};

export function bookingsCopy(lang: string | null | undefined): BookingsCopy {
  return COPY[resolveLang(lang)];
}
