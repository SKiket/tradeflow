import { t, type SupportedLang } from "@/lib/i18n";
import { statusLabel } from "@/lib/orders/display";
import { ORDER_STATUS } from "@/lib/orders/status";

const AFTER_PAID = new Set([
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

export const AFTER_DISPATCHED = new Set<string>([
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

export const DELIVERY_MILESTONES: Array<{
  label: string;
  reached: ReadonlySet<string>;
}> = [
  {
    label: "Order placed",
    reached: new Set([
      ORDER_STATUS.PENDING_CONFIRMATION,
      ORDER_STATUS.AWAITING_PAYMENT,
      ...AFTER_PAID,
    ]),
  },
  {
    label: "Paid",
    reached: AFTER_PAID,
  },
  {
    label: "Dispatched",
    reached: AFTER_DISPATCHED,
  },
  {
    label: "Delivered",
    reached: AFTER_DELIVERED,
  },
];

export type MilestoneState = "done" | "current" | "final" | "todo";

/** Latest reached step is current, or final when it is the last step. */
export function milestoneStates(reached: readonly boolean[]): MilestoneState[] {
  const latest = reached.lastIndexOf(true);
  return reached.map((isReached, index) => {
    if (!isReached) return "todo";
    if (index !== latest) return "done";
    return index === reached.length - 1 ? "final" : "current";
  });
}

/** Delivery tracking status line. PAID uses the awaiting-dispatch copy. */
export function deliveryStatusLine(lang: SupportedLang, status: string): string {
  if (status === ORDER_STATUS.PAID) {
    return t("tracking.paid_awaiting_dispatch", lang);
  }
  return statusLabel(status);
}
