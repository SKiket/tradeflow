import { t } from "@/lib/i18n";
import { collectByOrNull, formatCollectBy } from "@/lib/orders/collect-window";
import { ORDER_STATUS } from "@/lib/orders/status";

export const COLLECTION_REMINDER_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

export type CollectionReminderOrder = {
  status?: string | null;
  delivery_method?: string | null;
  deleted_at?: string | null;
  ready_for_collection_at?: string | null;
  collect_by?: string | null;
  collect_reminder_sent_at?: string | null;
  collect_overdue_notified_at?: string | null;
};

export function isCollectionCronCandidate(
  order: CollectionReminderOrder,
): boolean {
  return (
    order.status === ORDER_STATUS.PAID &&
    order.delivery_method === "collect" &&
    order.deleted_at == null &&
    Boolean(order.ready_for_collection_at?.trim()) &&
    Boolean(collectByOrNull(order.collect_by))
  );
}

/** Buyer reminder: collect_by is still in the future and within 2 days. */
export function isCollectionReminderDue(
  order: CollectionReminderOrder,
  now: Date = new Date(),
): boolean {
  if (!isCollectionCronCandidate(order)) return false;
  if (order.collect_reminder_sent_at) return false;
  const collectBy = collectByOrNull(order.collect_by);
  if (!collectBy) return false;
  const dueMs = new Date(collectBy).getTime();
  const nowMs = now.getTime();
  return dueMs > nowMs && dueMs - nowMs <= COLLECTION_REMINDER_WINDOW_MS;
}

/** Seller prompt: collect_by has passed and the order is still uncollected. */
export function isCollectionOverdueDue(
  order: CollectionReminderOrder,
  now: Date = new Date(),
): boolean {
  if (!isCollectionCronCandidate(order)) return false;
  if (order.collect_overdue_notified_at) return false;
  const collectBy = collectByOrNull(order.collect_by);
  if (!collectBy) return false;
  return new Date(collectBy).getTime() <= now.getTime();
}

export function collectionReminderText(params: {
  lang: string | null | undefined;
  orderRef: string;
  collectBy: string;
  url?: string;
}): string {
  const text = t("collect.reminder", params.lang, {
    ref: params.orderRef,
    date: formatCollectBy(params.collectBy, params.lang),
  });
  return params.url
    ? `${text}\n${t("dispatch.track_order", params.lang, { url: params.url })}`
    : text;
}

export function collectionOverdueSellerText(params: {
  lang: string | null | undefined;
  orderRef: string;
  collectBy: string;
  url: string;
}): string {
  return t("collect.overdue_seller", params.lang, {
    ref: params.orderRef,
    date: formatCollectBy(params.collectBy, params.lang),
    url: params.url,
  });
}

export function collectionCancelBuyerText(params: {
  lang: string | null | undefined;
  orderRef: string;
}): string {
  return t("collect.cancelled_uncollected", params.lang, {
    ref: params.orderRef,
  });
}

export function isCollectByPassed(
  collectBy: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const iso = collectByOrNull(collectBy);
  if (!iso) return false;
  return new Date(iso).getTime() <= now.getTime();
}
