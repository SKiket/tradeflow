import { t, type SupportedLang } from "@/lib/i18n";
import { statusLabel } from "@/lib/orders/display";
import { ORDER_STATUS } from "@/lib/orders/status";

/** Delivery tracking status line. PAID uses the awaiting-dispatch copy. */
export function deliveryStatusLine(lang: SupportedLang, status: string): string {
  if (status === ORDER_STATUS.PAID) {
    return t("tracking.paid_awaiting_dispatch", lang);
  }
  return statusLabel(status);
}
