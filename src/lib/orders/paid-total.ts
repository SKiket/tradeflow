import { t } from "@/lib/i18n";

/** Amount the buyer paid: goods plus delivery. Null fee counts as 0. */
export function buyerPaidPence(
  totalPence: number,
  deliveryFeePence: number | null | undefined,
): number {
  return Math.max(0, totalPence) + Math.max(0, deliveryFeePence ?? 0);
}

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** Secondary line under the paid total. Collection orders get none. */
export function deliveryPaidLine(
  deliveryMethod: string | null | undefined,
  deliveryFeePence: number | null | undefined,
  lang: string | null | undefined = "en",
): string | null {
  const fee = deliveryFeePence ?? 0;
  if (fee > 0) {
    return t("pay.includes_delivery", lang, { fee: formatPence(fee) });
  }
  if (deliveryMethod?.trim() === "delivery" && fee === 0) {
    return t("pay.includes_free_delivery", lang);
  }
  return null;
}

export function paidTotalDisplay(input: {
  totalPence: number;
  deliveryFeePence: number | null | undefined;
  deliveryMethod: string | null | undefined;
  lang?: string | null;
}): { paidPence: number; paidLabel: string; deliveryLine: string | null } {
  const paidPence = buyerPaidPence(input.totalPence, input.deliveryFeePence);
  return {
    paidPence,
    paidLabel: formatPence(paidPence),
    deliveryLine: deliveryPaidLine(
      input.deliveryMethod,
      input.deliveryFeePence,
      input.lang,
    ),
  };
}
