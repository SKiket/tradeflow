import { resolveLang, type SupportedLang } from "@/lib/i18n";

export type StockReportCopy = {
  navLabel: string;
  title: string;
  intro: string;
  stockValue: string;
  costed: (n: number) => string;
  missing: (n: number) => string;
  reorderCount: string;
  needsReordering: string;
  emptyReorder: string;
  available: string;
  threshold: string;
  sold30d: string;
  daysLeft: (n: number) => string;
  suggested: string;
  suggestedHint: string;
  lastSupplier: string;
  lastCost: string;
  receiveStock: string;
  copyList: string;
  copied: string;
  allStock: string;
  product: string;
  variant: string;
  onHand: string;
  averageCost: string;
  value: string;
  costNotSet: string;
  pageOf: (page: number, total: number) => string;
  prev: string;
  next: string;
  loadError: string;
};

const COPY: Record<SupportedLang, StockReportCopy> = {
  en: {
    navLabel: "Stock",
    title: "Stock",
    intro: "What your stock is worth, and what you need to reorder.",
    stockValue: "Stock value",
    costed: (n) =>
      n === 1 ? "1 product has a cost" : `${n} products have a cost`,
    missing: (n) =>
      n === 1
        ? "1 product has no cost yet, so it is NOT included"
        : `${n} products have no cost yet, so they are NOT included`,
    reorderCount: "Items to reorder",
    needsReordering: "Needs reordering",
    emptyReorder: "Nothing needs reordering right now.",
    available: "Available now",
    threshold: "Reorder at",
    sold30d: "Sold in the last 30 days",
    daysLeft: (n) =>
      n === 1 ? "about 1 day left at this pace" : `about ${n} days left at this pace`,
    suggested: "Suggested",
    suggestedHint: "A hint for 30 days at this pace — not an order.",
    lastSupplier: "Last supplier",
    lastCost: "Last unit cost",
    receiveStock: "Receive stock",
    copyList: "Copy reorder list",
    copied: "Copied",
    allStock: "All stock",
    product: "Product",
    variant: "Variant",
    onHand: "On hand",
    averageCost: "Average cost",
    value: "Value",
    costNotSet: "Cost not set",
    pageOf: (page, total) => `Page ${page} of ${total}`,
    prev: "Previous",
    next: "Next",
    loadError: "Couldn't load stock.",
  },
  fr: {
    navLabel: "Stock",
    title: "Stock",
    intro: "La valeur de votre stock, et ce qu’il faut recommander.",
    stockValue: "Valeur du stock",
    costed: (n) =>
      n === 1 ? "1 produit a un coût" : `${n} produits ont un coût`,
    missing: (n) =>
      n === 1
        ? "1 produit n’a pas encore de coût, il n’est PAS inclus"
        : `${n} produits n’ont pas encore de coût, ils ne sont PAS inclus`,
    reorderCount: "Articles à recommander",
    needsReordering: "À recommander",
    emptyReorder: "Rien à recommander pour le moment.",
    available: "Disponible",
    threshold: "Seuil",
    sold30d: "Vendus ces 30 derniers jours",
    daysLeft: (n) =>
      n === 1
        ? "environ 1 jour restant à ce rythme"
        : `environ ${n} jours restants à ce rythme`,
    suggested: "Suggestion",
    suggestedHint: "Une indication pour 30 jours à ce rythme — pas une commande.",
    lastSupplier: "Dernier fournisseur",
    lastCost: "Dernier coût unitaire",
    receiveStock: "Recevoir du stock",
    copyList: "Copier la liste",
    copied: "Copié",
    allStock: "Tout le stock",
    product: "Produit",
    variant: "Variante",
    onHand: "En stock",
    averageCost: "Coût moyen",
    value: "Valeur",
    costNotSet: "Coût non indiqué",
    pageOf: (page, total) => `Page ${page} sur ${total}`,
    prev: "Précédent",
    next: "Suivant",
    loadError: "Impossible de charger le stock.",
  },
};

export function stockReportCopy(
  lang: string | null | undefined,
): StockReportCopy {
  return COPY[resolveLang(lang)];
}
