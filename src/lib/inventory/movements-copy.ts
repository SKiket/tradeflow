import type { InventoryMovementReason, InventoryMovementRow } from "./movements";

export type InventoryLang = "en" | "fr";

export function resolveInventoryLang(
  raw: string | null | undefined,
): InventoryLang {
  const code = (raw ?? "en").trim().toLowerCase().slice(0, 2);
  return code === "fr" ? "fr" : "en";
}

const COPY = {
  en: {
    title: "Stock history",
    starts: "History starts 17 Nov 2026",
    empty: "No stock changes recorded yet",
    loadMore: "Load more",
    loadError: "Could not refresh stock history. Please try again.",
    stockAfter: (n: number) => `Stock now ${n}`,
    averageCost: (amount: string) => `Average cost: ${amount}`,
    costNotSet: "Cost not set",
    receiveStock: "Receive stock",
    quantityReceived: "Quantity received",
    costPerUnit: "Cost per unit (£)",
    supplier: "Supplier (optional)",
    reference: "Reference or invoice no. (optional)",
    saveReceipt: "Save",
    cancel: "Cancel",
    setCost: "Set cost",
    openingCostPrompt: "What did your current stock cost you per unit (£)?",
    saveCost: "Save cost",
    saving: "Saving…",
    preview: (stockFrom: number, stockTo: number, costFrom: string, costTo: string) =>
      `Stock: ${stockFrom} → ${stockTo} · Average cost: ${costFrom} → ${costTo}`,
    previewNoCost: (stockFrom: number, stockTo: number, costTo: string) =>
      `Stock: ${stockFrom} → ${stockTo} · Average cost: ${costTo}`,
    errors: {
      quantity: "Enter a whole number of at least 1.",
      cost: "Enter the cost per unit in pounds, for example 2.50.",
      tooLong: "Supplier and reference can be up to 80 characters.",
      notFound: "This option could not be found.",
      notAllowed: "You cannot change stock for this shop.",
      alreadySet: "Cost is already set. Use Receive stock to change it.",
      failed: "Could not save. Please try again.",
    },
    reasons: {
      sale: (orderRef: string | null) =>
        orderRef ? `Sold, order ${orderRef}` : "Sold",
      restock_cancellation: (orderRef: string | null) =>
        orderRef
          ? `Returned to stock (cancelled order ${orderRef})`
          : "Returned to stock (cancellation)",
      restock_return: (orderRef: string | null) =>
        orderRef
          ? `Returned to stock, order ${orderRef}`
          : "Returned to stock",
      manual_adjustment: () => "You changed stock",
      initial: () => "Starting stock",
      other: () => "Stock updated",
      purchase: () => "You received stock",
    } satisfies Record<
      InventoryMovementReason,
      (orderRef: string | null) => string
    >,
  },
  fr: {
    title: "Historique du stock",
    starts: "L’historique commence le 17 nov. 2026",
    empty: "Aucun mouvement de stock enregistré",
    loadMore: "Voir plus",
    loadError: "Impossible d’actualiser l’historique du stock. Réessayez.",
    stockAfter: (n: number) => `Stock : ${n}`,
    averageCost: (amount: string) => `Coût moyen : ${amount}`,
    costNotSet: "Coût non indiqué",
    receiveStock: "Recevoir du stock",
    quantityReceived: "Quantité reçue",
    costPerUnit: "Coût unitaire (£)",
    supplier: "Fournisseur (facultatif)",
    reference: "Référence ou n° de facture (facultatif)",
    saveReceipt: "Enregistrer",
    cancel: "Annuler",
    setCost: "Indiquer le coût",
    openingCostPrompt: "Combien vous a coûté votre stock actuel, par unité (£) ?",
    saveCost: "Enregistrer le coût",
    saving: "Enregistrement…",
    preview: (stockFrom: number, stockTo: number, costFrom: string, costTo: string) =>
      `Stock : ${stockFrom} → ${stockTo} · Coût moyen : ${costFrom} → ${costTo}`,
    previewNoCost: (stockFrom: number, stockTo: number, costTo: string) =>
      `Stock : ${stockFrom} → ${stockTo} · Coût moyen : ${costTo}`,
    errors: {
      quantity: "Indiquez un nombre entier d’au moins 1.",
      cost: "Indiquez le coût unitaire en livres, par exemple 2.50.",
      tooLong: "Le fournisseur et la référence peuvent contenir 80 caractères au plus.",
      notFound: "Cette option est introuvable.",
      notAllowed: "Vous ne pouvez pas modifier le stock de cette boutique.",
      alreadySet: "Le coût est déjà indiqué. Utilisez Recevoir du stock pour le modifier.",
      failed: "Enregistrement impossible. Réessayez.",
    },
    reasons: {
      sale: (orderRef: string | null) =>
        orderRef ? `Vendu, commande ${orderRef}` : "Vendu",
      restock_cancellation: (orderRef: string | null) =>
        orderRef
          ? `Remis en stock (commande annulée ${orderRef})`
          : "Remis en stock (annulation)",
      restock_return: (orderRef: string | null) =>
        orderRef
          ? `Remis en stock, commande ${orderRef}`
          : "Remis en stock",
      manual_adjustment: () => "Vous avez modifié le stock",
      initial: () => "Stock initial",
      other: () => "Stock mis à jour",
      purchase: () => "Vous avez reçu du stock",
    } satisfies Record<
      InventoryMovementReason,
      (orderRef: string | null) => string
    >,
  },
} as const;

export function inventoryCopy(lang: InventoryLang) {
  return COPY[lang];
}

export function formatMovementLine(
  row: InventoryMovementRow,
  lang: InventoryLang,
): { change: string; reason: string; when: string; stockAfter: string } {
  const pack = COPY[lang];
  const sign = row.change > 0 ? `+${row.change}` : String(row.change);
  let when = row.createdAt.slice(0, 10);
  try {
    when = new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date(row.createdAt));
  } catch {
    /* keep iso date */
  }
  return {
    change: sign,
    reason: pack.reasons[row.reason](row.orderRef),
    when,
    stockAfter: pack.stockAfter(row.stockAfter),
  };
}
