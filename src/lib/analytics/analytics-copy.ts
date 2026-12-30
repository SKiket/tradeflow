import { resolveLang, type SupportedLang } from "@/lib/i18n";
import type { AnalyticsRange } from "@/lib/analytics/ranges";

export type AnalyticsCopy = {
  title: string;
  subtitle: string;
  loadError: string;
  productsError: string;
  periodAria: string;
  range: Record<AnalyticsRange, string>;
  thisPeriod: (range: AnalyticsRange) => string;
  priorPeriod: (range: AnalyticsRange) => string;
  revenue: (period: string) => string;
  orders: string;
  priorOrders: (prior: string, count: number) => string;
  aov: string;
  aovHint: string;
  repeatRevenue: string;
  repeatHint: (amount: string) => string;
  grossProfit: string;
  margin: string;
  missingProfitHint: string;
  stockLink: string;
  coverage: (percent: number, items: number) => string;
  noPrior: string;
  vsPrior: string;
  lapsed: (count: number, days: number) => string;
  lapsedNone: (days: number) => string;
  revenueBy: (range: AnalyticsRange) => string;
  noPaidOrders: string;
  periodCol: string;
  ordersCol: string;
  revenueCol: string;
  topProducts: string;
  noProductSales: string;
  sold: (quantity: number) => string;
  profitCol: string;
  marginCol: string;
  dash: string;
};

const COPY: Record<SupportedLang, AnalyticsCopy> = {
  en: {
    title: "Analytics",
    subtitle: "Live from paid orders, net of refunds. Not the 3-day cache.",
    loadError: "Couldn't load analytics.",
    productsError: "Couldn't load products.",
    periodAria: "Period",
    range: { day: "Day", week: "Week", month: "Month", year: "Year" },
    thisPeriod: (range) => (range === "day" ? "Today" : `This ${range}`),
    priorPeriod: (range) => (range === "day" ? "yesterday" : `last ${range}`),
    revenue: (period) => `${period} revenue`,
    orders: "Orders",
    priorOrders: (prior, count) => `Prior ${prior}: ${count}`,
    aov: "Average order value",
    aovHint: "Net revenue / orders this period",
    repeatRevenue: "Repeat revenue",
    repeatHint: (amount) => `${amount} from returning buyers`,
    grossProfit: "Gross profit",
    margin: "Margin",
    missingProfitHint: "Add costs when you receive stock to see your profit",
    stockLink: "Stock",
    coverage: (percent, items) =>
      items === 1
        ? `Based on ${percent}% of your sales. 1 item sold had no cost recorded, so they are not included.`
        : `Based on ${percent}% of your sales. ${items} items sold had no cost recorded, so they are not included.`,
    noPrior: "No prior period",
    vsPrior: "vs prior",
    lapsed: (count, days) =>
      count === 1
        ? `1 customer hasn't ordered in ${days}+ days`
        : `${count} customers haven't ordered in ${days}+ days`,
    lapsedNone: (days) => `Lapsed: 0 customers beyond ${days} days.`,
    revenueBy: (range) => `Revenue by ${range}`,
    noPaidOrders: "No paid orders yet.",
    periodCol: "Period",
    ordersCol: "Orders",
    revenueCol: "Revenue",
    topProducts: "Top products by revenue",
    noProductSales: "No product sales in this period.",
    sold: (quantity) => `${quantity} sold`,
    profitCol: "Profit",
    marginCol: "Margin",
    dash: "—",
  },
  fr: {
    title: "Analytique",
    subtitle:
      "En direct à partir des commandes payées, nettes des remboursements. Pas le cache de 3 jours.",
    loadError: "Impossible de charger l'analytique.",
    productsError: "Impossible de charger les produits.",
    periodAria: "Période",
    range: { day: "Jour", week: "Semaine", month: "Mois", year: "Année" },
    thisPeriod: (range) =>
      range === "day"
        ? "Aujourd'hui"
        : range === "week"
          ? "Cette semaine"
          : range === "month"
            ? "Ce mois"
            : "Cette année",
    priorPeriod: (range) =>
      range === "day"
        ? "hier"
        : range === "week"
          ? "la semaine dernière"
          : range === "month"
            ? "le mois dernier"
            : "l'année dernière",
    revenue: (period) => `Chiffre d'affaires — ${period}`,
    orders: "Commandes",
    priorOrders: (prior, count) => `Période précédente (${prior}) : ${count}`,
    aov: "Panier moyen",
    aovHint: "Chiffre net / commandes sur cette période",
    repeatRevenue: "Clients fidèles",
    repeatHint: (amount) => `${amount} provenant d'acheteurs déjà clients`,
    grossProfit: "Marge brute",
    margin: "Taux de marge",
    missingProfitHint:
      "Ajoutez les coûts à la réception du stock pour voir votre marge",
    stockLink: "Stock",
    coverage: (percent, items) =>
      items === 1
        ? `Basé sur ${percent} % de vos ventes. 1 article vendu n'avait pas de coût enregistré, il n'est donc pas inclus.`
        : `Basé sur ${percent} % de vos ventes. ${items} articles vendus n'avaient pas de coût enregistré, ils ne sont donc pas inclus.`,
    noPrior: "Pas de période précédente",
    vsPrior: "vs période précédente",
    lapsed: (count, days) =>
      count === 1
        ? `1 client n'a pas commandé depuis ${days} jours ou plus`
        : `${count} clients n'ont pas commandé depuis ${days} jours ou plus`,
    lapsedNone: (days) =>
      `Inactifs : 0 client au-delà de ${days} jours.`,
    revenueBy: (range) =>
      range === "day"
        ? "Chiffre d'affaires par jour"
        : range === "week"
          ? "Chiffre d'affaires par semaine"
          : range === "month"
            ? "Chiffre d'affaires par mois"
            : "Chiffre d'affaires par année",
    noPaidOrders: "Aucune commande payée pour le moment.",
    periodCol: "Période",
    ordersCol: "Commandes",
    revenueCol: "Chiffre d'affaires",
    topProducts: "Meilleurs produits par chiffre d'affaires",
    noProductSales: "Aucune vente de produit sur cette période.",
    sold: (quantity) => (quantity === 1 ? "1 vendu" : `${quantity} vendus`),
    profitCol: "Marge",
    marginCol: "Taux",
    dash: "—",
  },
};

export function analyticsCopy(
  lang: string | null | undefined,
): AnalyticsCopy {
  return COPY[resolveLang(lang)];
}

export function formatProfitChangeLabel(
  changePercent: number | null,
  copy: AnalyticsCopy,
): string {
  if (changePercent == null) return copy.noPrior;
  if (changePercent === 0) return `0% ${copy.vsPrior}`;
  const sign = changePercent > 0 ? "+" : "";
  return `${sign}${changePercent}% ${copy.vsPrior}`;
}

export function formatMarginLabel(
  value: number | null,
  dash: string,
): string {
  if (value == null) return dash;
  return `${value.toFixed(1)}%`;
}
