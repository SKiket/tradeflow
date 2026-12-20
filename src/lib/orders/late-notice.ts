/**
 * Buyer late-notice rules (Step 34b-3b).
 * Calendar maths is Europe/London.
 */
import { t } from "@/lib/i18n";
import {
  estimateDelivery,
  formatEstimateWindow,
  londonClock,
  type DeliveryService,
  type DispatchSchedule,
} from "@/lib/orders/delivery-estimate";
import { ORDER_STATUS } from "@/lib/orders/status";

/** First London hour a buyer late notice may send. */
export const LATE_NOTICE_FIRST_HOUR = 9;

/** Last London hour a buyer late notice may send. */
export const LATE_NOTICE_LAST_HOUR = 18;

export const MAX_LATE_NOTICE_ATTEMPTS = 3;

/**
 * Turned on in 34b-3c when buyers can really cancel for a refund.
 * Until then the notice must NOT offer it.
 */
export const LATE_NOTICE_OFFERS_CANCEL = false;

export type LateNoticeOrder = {
  status?: string | null;
  delivery_method?: string | null;
  deleted_at?: string | null;
  dispatch_by?: string | null;
};

export function isLateUndispatched(
  order: LateNoticeOrder,
  todayYmd: string,
): boolean {
  const due =
    typeof order.dispatch_by === "string" && order.dispatch_by.trim()
      ? order.dispatch_by.slice(0, 10)
      : null;
  return (
    order.status === ORDER_STATUS.PAID &&
    order.delivery_method === "delivery" &&
    order.deleted_at == null &&
    due != null &&
    due < todayYmd
  );
}

export function lateNoticeWindowOpen(now: Date): boolean {
  const hour = londonClock(now).hour;
  return hour >= LATE_NOTICE_FIRST_HOUR && hour <= LATE_NOTICE_LAST_HOUR;
}

export function revisedEstimate(params: {
  now: Date;
  schedule: DispatchSchedule;
  service?: DeliveryService | string | null;
}): { from: string; to: string } {
  const today = londonClock(params.now).ymd;
  const service: DeliveryService =
    params.service === "next_day" ? "next_day" : "standard";
  const estimate = estimateDelivery({
    at: params.now,
    schedule: params.schedule,
    service,
  });
  const from = estimate.from < today ? today : estimate.from;
  const to = estimate.to < from ? from : estimate.to < today ? today : estimate.to;
  return { from, to };
}

export function lateNoticeText(params: {
  lang: "en" | "fr";
  orderRef: string;
  shopName: string;
  window: string;
  url: string;
  offersCancel: boolean;
}): string {
  const base =
    params.lang === "fr"
      ? `Désolé — votre commande ${params.orderRef} de ${params.shopName} n'a pas encore été envoyée. Elle devrait maintenant arriver ${params.window}. Vous pouvez la suivre ici : ${params.url}.`
      : `Sorry — your order ${params.orderRef} from ${params.shopName} has not been sent yet. It is now expected to arrive ${params.window}. You can follow it here: ${params.url}.`;
  if (!params.offersCancel) return base;
  const cancel =
    params.lang === "fr"
      ? "Si vous préférez, vous pouvez annuler cette commande et être remboursé."
      : "If you prefer, you can cancel this order and receive a refund.";
  return `${base} ${cancel}`;
}

export function runningLateLine(
  from: string,
  to: string,
  lang: "en" | "fr" | string = "en",
): string {
  return t("tracking.running_late", lang, {
    window: formatEstimateWindow(from, to, lang),
  });
}
