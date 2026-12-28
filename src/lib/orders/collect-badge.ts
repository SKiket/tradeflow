import { t } from "@/lib/i18n";
import { ORDER_STATUS } from "@/lib/orders/status";

export type CollectBadge = { label: string; className: string };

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
          className:
            "border border-[var(--copalla-amber)] bg-[var(--copalla-amber)] text-[var(--copalla-navy)]",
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
