export type PackLang = "en" | "fr";

export function resolvePackLang(raw: string | null | undefined): PackLang {
  return (raw ?? "en").trim().toLowerCase().startsWith("fr") ? "fr" : "en";
}

const COPY = {
  en: {
    toPack: "To pack",
    markAll: "Mark all packed",
    markAllConfirm: (n: number) =>
      `Mark ${n} orders packed using the quoted parcel sizes and weights?`,
    packing: "Packing",
    parcel: "Parcel",
    size: "Size",
    weightGrams: "Weight (g)",
    weightKg: (kg: string) => `${kg} kg`,
    addParcel: "Add parcel",
    removeParcel: "Remove",
    markPacked: "Mark packed",
    packedOn: (date: string) => `Packed on ${date}`,
    undo: "Undo",
    cancel: "Cancel",
    packed: "Packed",
    overdue: "Overdue",
    dispatchBy: "Dispatch by",
    biggerNote: "This is bigger or heavier than the buyer was quoted for.",
    emptyToPack: "No delivery orders waiting to be packed.",
    overdueToPack: (n: number) =>
      `${n} orders are past their dispatch date. Pack them to keep your delivery promise.`,
    letter: "Letter",
    small: "Small",
    medium: "Medium",
    large: "Large",
  },
  fr: {
    toPack: "À emballer",
    markAll: "Tout marquer emballé",
    markAllConfirm: (n: number) =>
      `Marquer ${n} commande${n === 1 ? "" : "s"} comme emballée${n === 1 ? "" : "s"} avec les tailles et poids de colis devisés ?`,
    packing: "Emballage",
    parcel: "Colis",
    size: "Taille",
    weightGrams: "Poids (g)",
    weightKg: (kg: string) => `${kg} kg`,
    addParcel: "Ajouter un colis",
    removeParcel: "Retirer",
    markPacked: "Marquer emballé",
    packedOn: (date: string) => `Emballé le ${date}`,
    undo: "Annuler",
    cancel: "Annuler",
    packed: "Emballé",
    overdue: "En retard",
    dispatchBy: "À envoyer avant le",
    biggerNote:
      "Ce colis est plus grand ou plus lourd que le devis envoyé à l'acheteur.",
    emptyToPack: "Aucune commande en livraison à emballer.",
    overdueToPack: (n: number) =>
      `${n} commandes ont dépassé leur date d'envoi. Emballez-les pour tenir votre promesse de livraison.`,
    letter: "Lettre",
    small: "Petit",
    medium: "Moyen",
    large: "Grand",
  },
} as const;

export function packCopy(lang: PackLang) {
  return COPY[lang];
}
