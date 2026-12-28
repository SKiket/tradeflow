import { t } from "@/lib/i18n";
import { ORDER_STATUS } from "@/lib/orders/status";

export type CollectBadge = { label: string; className: string };

const TO_PREPARE_CLASS =
  "border border-[var(--copalla-amber)] bg-[var(--copalla-amber)] text-[var(--copalla-navy)]";

/** Seller badge for collect orders. Null means keep the generic status badge. */
export function collectBadge(params: {
  deliveryMethod: string | null | undefined;
  status: string;
  readyForCollectionAt: string | null | undefined;
  lang: string | null | undefined;
}): CollectBadge | null {
  if (params.deliveryMethod !== "collect") return null;
  if (params.status === ORDER_STATUS.PAID) {
    return params.readyForCollectionAt
      ? {
          label: t("collect.badge_ready", params.lang),
          className:
            "border border-tradeflow-status-info-border bg-tradeflow-status-info text-tradeflow-status-info-text",
        }
      : {
          label: t("collect.badge_to_prepare", params.lang),
          className: TO_PREPARE_CLASS,
        };
  }
  if (params.status === ORDER_STATUS.DELIVERED) {
    return {
      label: t("collect.badge_collected", params.lang),
      className:
        "border border-tradeflow-status-paid-border bg-tradeflow-status-paid text-tradeflow-status-paid-text",
    };
  }
  return null;
}

/** Small amber badge when a ready collect order has an unconfirmed time. */
export function collectTimeSuggestedBadge(params: {
  deliveryMethod: string | null | undefined;
  status: string;
  readyForCollectionAt: string | null | undefined;
  proposedText: string | null | undefined;
  confirmedAt: string | null | undefined;
  lang: string | null | undefined;
}): CollectBadge | null {
  if (params.deliveryMethod !== "collect") return null;
  if (params.status !== ORDER_STATUS.PAID) return null;
  if (!params.readyForCollectionAt) return null;
  if (!params.proposedText?.trim()) return null;
  if (params.confirmedAt) return null;
  return {
    label: t("collect.badge_time_suggested", params.lang),
    className:
      "border border-tradeflow-status-warning-border bg-tradeflow-status-warning text-tradeflow-status-warning-text",
  };
}

/** Seller badge for unpacked paid delivery orders. Null keeps the generic badge. */
export function deliveryBadge(params: {
  deliveryMethod: string | null | undefined;
  status: string;
  packedAt: string | null | undefined;
  lang: string | null | undefined;
}): CollectBadge | null {
  if (
    params.deliveryMethod !== "delivery" ||
    params.status !== ORDER_STATUS.PAID ||
    params.packedAt
  ) {
    return null;
  }
  return {
    label: t("delivery.badge_to_prepare", params.lang),
    className: TO_PREPARE_CLASS,
  };
}

export function orderTypeLabel(
  deliveryMethod: string | null | undefined,
  lang: string | null | undefined,
): string | null {
  if (deliveryMethod === "collect") return t("orders.type_collection", lang);
  if (deliveryMethod === "delivery") return t("orders.type_delivery", lang);
  return null;
}
