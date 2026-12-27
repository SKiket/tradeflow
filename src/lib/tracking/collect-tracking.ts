import { t, type SupportedLang } from "@/lib/i18n";
import { statusLabel } from "@/lib/orders/display";
import { isMissingColumnError } from "@/lib/orders/delivery-options";
import { ORDER_STATUS } from "@/lib/orders/status";

const AFTER_PAID = new Set<string>([
  ORDER_STATUS.PAID,
  ORDER_STATUS.DISPATCHED,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.RETURN_REQUESTED,
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURN_DECLINED,
  ORDER_STATUS.RETURNED,
  ORDER_STATUS.REFUND_PENDING,
  ORDER_STATUS.PARTIALLY_REFUNDED,
  ORDER_STATUS.REFUNDED,
]);

const AFTER_DELIVERED = new Set<string>([
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.RETURN_REQUESTED,
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURN_DECLINED,
  ORDER_STATUS.RETURNED,
]);

/** Missing column or empty value means the collect order is not ready yet. */
export function readyForCollectionAtOrNull(
  value: unknown,
  errorMessage?: string | null,
): string | null {
  if (
    errorMessage &&
    isMissingColumnError(errorMessage, "ready_for_collection_at")
  ) {
    return null;
  }
  return typeof value === "string" && value.trim() ? value : null;
}

export function collectReadyReached(params: {
  status: string;
  readyForCollectionAt: string | null;
}): boolean {
  if (params.readyForCollectionAt) return true;
  return AFTER_DELIVERED.has(params.status);
}

export function collectMilestoneSteps(
  lang: SupportedLang,
  status: string,
  readyForCollectionAt: string | null,
): Array<{ label: string; done: boolean }> {
  return [
    {
      label: "Order placed",
      done: new Set([
        ORDER_STATUS.PENDING_CONFIRMATION,
        ORDER_STATUS.AWAITING_PAYMENT,
        ...AFTER_PAID,
      ]).has(status),
    },
    {
      label: t("tracking.ready_to_collect", lang),
      done: collectReadyReached({ status, readyForCollectionAt }),
    },
    {
      label: t("tracking.collected", lang),
      done: AFTER_DELIVERED.has(status),
    },
  ];
}

export function collectStatusLine(
  lang: SupportedLang,
  status: string,
  readyForCollectionAt: string | null,
): string {
  if (status === ORDER_STATUS.PAID) {
    return readyForCollectionAt
      ? t("tracking.ready_to_collect", lang)
      : t("tracking.paid_awaiting_collection", lang);
  }
  if (status === ORDER_STATUS.DELIVERED) {
    return t("tracking.collected", lang);
  }
  return statusLabel(status);
}
