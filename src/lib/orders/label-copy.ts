import type { PackLang } from "@/lib/orders/pack-copy";

export type LabelLang = PackLang;

const COPY = {
  en: {
    buyLabels: "Buy labels",
    buyLabelsFor: (n: number) =>
      `Buy labels for ${n} order${n === 1 ? "" : "s"}`,
    buyConfirm:
      "Buy labels now? Your account is charged the label cost per parcel.",
    buyConfirmCovered:
      "Labels are bought for you; the delivery fee the buyer paid covers them.",
    readyToBuy: (n: number) => `Ready to buy labels (${n})`,
    notPackedYet: (n: number) => `Not packed yet (${n})`,
    retry: "Retry",
    printAll: "Print all labels",
    shipping: "Shipping",
    parcelLine: (
      index: number,
      total: number,
      carrier: string,
      tracking: string,
    ) => `Parcel ${index} of ${total} · ${carrier} · ${tracking}`,
    labelPdf: "label (PDF)",
    qrCode: "QR code",
    dropOffQr: "Drop-off QR code",
    boughtCount: (n: number) => `${n} bought`,
    attentionCount: (n: number) => `${n} need attention`,
    chooseCourier: "Choose a courier yourself",
    costTooHigh:
      "The cheapest suitable service costs more than we quoted the buyer, so we did not buy it. Choose a courier yourself.",
    noService:
      "No suitable courier service was found for this parcel. Choose a courier yourself.",
    courierOptions: "Courier options",
    quoting: "Getting courier prices…",
    quoteFailed: "We could not get courier prices.",
    overAllowance: "Costs more than the delivery fee the buyer paid",
    extraCharged: (amount: string) => `+ ${amount} charged to you`,
    extraAgree: (amount: string) =>
      `I agree ${amount} will be deducted from my payout for this label`,
    extraDeducted: (amount: string) => `Extra label cost deducted: ${amount}`,
    extraNotRecovered: (amount: string) => `Not yet recovered: ${amount}`,
    extraConfirmRequired:
      "Confirm the extra label cost before buying this label.",
    extraConfirmMismatch:
      "The extra label cost changed. Refresh the prices and confirm again.",
    days: (n: number | null) =>
      n == null ? "transit time not quoted" : `${n} day${n === 1 ? "" : "s"}`,
    alreadyBought: "Label already bought",
    pickAnother: "Pick another option above and try again",
    choiceOverAllowance:
      "That courier option costs more than the delivery fee the buyer paid, so we did not buy it.",
    choiceMissing: "Pick a courier option for every parcel.",
    choiceInvalid:
      "That courier option is no longer valid for this parcel. Refresh the prices and pick again.",
    partial: (bought: number, total: number) =>
      `Label ${bought} of ${total} is bought. Try again to buy the rest.`,
    genericFail:
      "We could not buy the labels. Nothing was charged for failed parcels. Try again.",
    addressFail:
      "The dispatch or delivery address needs checking before labels can be bought.",
    skippedCap: "This run already processed 25 orders. Try again for the rest.",
    alreadyDispatched: "This order already has labels.",
    alreadyInProgress:
      "Labels are already being bought for this order. Try again in a few minutes.",
    autoBuyLine: (hour: string) =>
      `Labels are bought automatically at ${hour} on your dispatch days`,
    notPacked: "This order has not been packed.",
    collectSkip: "Collect orders do not need shipping labels.",
    unpaidSkip: "This order is not paid yet.",
    notFound: "Order not found.",
    nothingToPrint: "No labels are ready to print.",
    cancel: "Cancel",
  },
  fr: {
    buyLabels: "Acheter les étiquettes",
    buyLabelsFor: (n: number) =>
      `Acheter les étiquettes pour ${n} commande${n === 1 ? "" : "s"}`,
    buyConfirm:
      "Acheter les étiquettes maintenant ? Votre compte est débité du coût de l'étiquette par colis.",
    buyConfirmCovered:
      "Les étiquettes sont achetées pour vous ; les frais de livraison payés par l'acheteur les couvrent.",
    readyToBuy: (n: number) => `Prêtes à acheter les étiquettes (${n})`,
    notPackedYet: (n: number) => `Pas encore emballées (${n})`,
    retry: "Réessayer",
    printAll: "Imprimer toutes les étiquettes",
    shipping: "Expédition",
    parcelLine: (
      index: number,
      total: number,
      carrier: string,
      tracking: string,
    ) => `Colis ${index} sur ${total} · ${carrier} · ${tracking}`,
    labelPdf: "étiquette (PDF)",
    qrCode: "QR code",
    dropOffQr: "QR code de dépôt",
    boughtCount: (n: number) => `${n} achetée${n === 1 ? "" : "s"}`,
    attentionCount: (n: number) => `${n} à vérifier`,
    chooseCourier: "Choisissez vous-même un transporteur",
    costTooHigh:
      "Le service adapté le moins cher coûte plus cher que le devis envoyé à l'acheteur, donc nous ne l'avons pas acheté. Choisissez vous-même un transporteur.",
    noService:
      "Aucun service de transporteur adapté n'a été trouvé pour ce colis. Choisissez vous-même un transporteur.",
    courierOptions: "Options de transporteur",
    quoting: "Recherche des prix des transporteurs…",
    quoteFailed: "Nous n'avons pas pu obtenir les prix des transporteurs.",
    overAllowance: "Coûte plus que les frais de livraison payés par l'acheteur",
    extraCharged: (amount: string) => `+ ${amount} à votre charge`,
    extraAgree: (amount: string) =>
      `J'accepte que ${amount} soient déduits de mon versement pour cette étiquette`,
    extraDeducted: (amount: string) =>
      `Coût d'étiquette supplémentaire déduit : ${amount}`,
    extraNotRecovered: (amount: string) => `Pas encore récupéré : ${amount}`,
    extraConfirmRequired:
      "Confirmez le coût d'étiquette supplémentaire avant d'acheter cette étiquette.",
    extraConfirmMismatch:
      "Le coût d'étiquette supplémentaire a changé. Actualisez les prix et confirmez à nouveau.",
    days: (n: number | null) =>
      n == null ? "délai non communiqué" : `${n} jour${n > 1 ? "s" : ""}`,
    alreadyBought: "Étiquette déjà achetée",
    pickAnother: "Choisissez une autre option ci-dessus et réessayez",
    choiceOverAllowance:
      "Cette option de transporteur coûte plus que les frais de livraison payés par l'acheteur, donc nous ne l'avons pas achetée.",
    choiceMissing: "Choisissez une option de transporteur pour chaque colis.",
    choiceInvalid:
      "Cette option de transporteur n'est plus valable pour ce colis. Actualisez les prix et choisissez à nouveau.",
    partial: (bought: number, total: number) =>
      `L'étiquette ${bought} sur ${total} est achetée. Réessayez pour acheter le reste.`,
    genericFail:
      "Nous n'avons pas pu acheter les étiquettes. Rien n'a été facturé pour les colis en échec. Réessayez.",
    addressFail:
      "L'adresse d'expédition ou de livraison doit être vérifiée avant d'acheter les étiquettes.",
    skippedCap:
      "Cette fois, 25 commandes ont déjà été traitées. Réessayez pour le reste.",
    alreadyDispatched: "Cette commande a déjà des étiquettes.",
    alreadyInProgress:
      "Les étiquettes sont déjà en cours d'achat pour cette commande. Réessayez dans quelques minutes.",
    autoBuyLine: (hour: string) =>
      `Les étiquettes sont achetées automatiquement à ${hour} les jours où vous envoyez`,
    notPacked: "Cette commande n'est pas encore emballée.",
    collectSkip: "Les commandes à retirer n'ont pas besoin d'étiquette.",
    unpaidSkip: "Cette commande n'est pas encore payée.",
    notFound: "Commande introuvable.",
    nothingToPrint: "Aucune étiquette n'est prête à imprimer.",
    cancel: "Annuler",
  },
} as const;

export function labelCopy(lang: LabelLang) {
  return COPY[lang];
}

/** GBP for seller label copy. EN £1.68, FR 1,68 £. */
export function formatLabelPence(pence: number, lang: LabelLang): string {
  if (lang === "fr") {
    return `${(pence / 100).toFixed(2).replace(".", ",")} £`;
  }
  return `£${(pence / 100).toFixed(2)}`;
}

const EXISTING_ADDRESS_MESSAGES = [
  "Set your dispatch address in Settings before buying a shipping label.",
  "Your dispatch postcode is not a valid UK postcode. Update it in Settings.",
  "The delivery postcode is not a valid UK postcode. The order was not dispatched.",
  "This order has no delivery address. The buyer must complete Checkout with a shipping address before dispatch.",
  "Your dispatch address could not be validated. Update it in Settings and try again.",
  "The delivery address could not be validated. The order was not dispatched.",
];

export type SellerLabelFailure = {
  message: string;
  retry: boolean;
  manualDispatch: boolean;
};

export function sellerLabelFailure(params: {
  reason: string;
  bought: number;
  total: number;
  lang: LabelLang;
}): SellerLabelFailure {
  const copy = labelCopy(params.lang);
  const reason = params.reason.trim();
  if (params.bought > 0 && params.total > params.bought) {
    return {
      message: copy.partial(params.bought, params.total),
      retry: true,
      manualDispatch: false,
    };
  }
  if (reason === "already_in_progress") {
    return { message: copy.alreadyInProgress, retry: true, manualDispatch: false };
  }
  if (reason === "label_cost_too_high") {
    return { message: copy.costTooHigh, retry: false, manualDispatch: true };
  }
  if (reason === "no_suitable_service") {
    return { message: copy.noService, retry: false, manualDispatch: true };
  }
  if (reason === "rate_over_allowance") {
    return { message: copy.choiceOverAllowance, retry: false, manualDispatch: true };
  }
  if (reason === "extra_confirm_required") {
    return { message: copy.extraConfirmRequired, retry: false, manualDispatch: false };
  }
  if (reason === "extra_confirm_mismatch") {
    return { message: copy.extraConfirmMismatch, retry: false, manualDispatch: false };
  }
  if (reason === "rate_choice_missing") {
    return { message: copy.choiceMissing, retry: false, manualDispatch: true };
  }
  if (reason === "rate_choice_invalid") {
    return { message: copy.choiceInvalid, retry: false, manualDispatch: true };
  }
  if (reason === "address") {
    return {
      message: copy.addressFail,
      retry: false,
      manualDispatch: false,
    };
  }
  if (EXISTING_ADDRESS_MESSAGES.includes(reason)) {
    return { message: reason, retry: false, manualDispatch: false };
  }
  if (reason === "This order has not been packed." || reason === copy.notPacked) {
    return { message: copy.notPacked, retry: false, manualDispatch: false };
  }
  if (
    reason === "Collect orders do not need shipping labels." ||
    reason === "Only delivery orders can buy shipping labels." ||
    reason === copy.collectSkip
  ) {
    return { message: copy.collectSkip, retry: false, manualDispatch: false };
  }
  if (
    /^Cannot buy labels for an order in status /.test(reason) ||
    reason === copy.unpaidSkip
  ) {
    return { message: copy.unpaidSkip, retry: false, manualDispatch: false };
  }
  if (
    reason === copy.alreadyDispatched ||
    reason === "This order already has labels."
  ) {
    return { message: copy.alreadyDispatched, retry: false, manualDispatch: false };
  }
  if (reason === copy.notFound || reason === "Order not found.") {
    return { message: copy.notFound, retry: false, manualDispatch: false };
  }
  if (reason === copy.skippedCap || reason === COPY.en.skippedCap) {
    return { message: copy.skippedCap, retry: false, manualDispatch: false };
  }
  return { message: copy.genericFail, retry: true, manualDispatch: false };
}

export function isSkipBuyReason(reason: string): boolean {
  const value = reason.trim();
  return (
    value === "Order not found." ||
    value === COPY.en.notFound ||
    value === COPY.fr.notFound ||
    value === "This order has not been packed." ||
    value === COPY.en.notPacked ||
    value === COPY.fr.notPacked ||
    value === "Collect orders do not need shipping labels." ||
    value === "Only delivery orders can buy shipping labels." ||
    value === COPY.en.collectSkip ||
    value === COPY.fr.collectSkip ||
    value === "This order already has labels." ||
    value === COPY.en.alreadyDispatched ||
    value === COPY.fr.alreadyDispatched ||
    value === COPY.en.skippedCap ||
    value === COPY.fr.skippedCap ||
    value === COPY.en.unpaidSkip ||
    value === COPY.fr.unpaidSkip ||
    /^Cannot buy labels for an order in status /.test(value)
  );
}

const RAW_LEAK =
  /shippo_|object_id|sk_live|sk_test|Shippo did not|Shippo could not|Shippo returned/i;

export function containsRawShippoLeak(text: string): boolean {
  return RAW_LEAK.test(text);
}
