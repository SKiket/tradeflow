/**
 * Automatic cancel of unpacked paid delivery orders (Step 34b-3c-2).
 * Ships dark: AUTO_CANCEL_ENABLED stays false until turned on.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { orderHasOpenDispute } from "@/lib/disputes/open-disputes";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  cancelLateOrder,
  type CancelLateOrderDeps,
} from "@/lib/orders/cancel-late-order";
import {
  addCalendarDays,
  addLondonWorkingDays,
  formatDispatchByDate,
  londonClock,
} from "@/lib/orders/delivery-estimate";
import { lateNoticeWindowOpen } from "@/lib/orders/late-notice";
import { buyerPaidTotalPence } from "@/lib/orders/refund-order";
import { formatBuyerPaidAmount } from "@/lib/orders/buyer-cancel";
import { ORDER_STATUS } from "@/lib/orders/status";
import {
  notifySellerOfAutoCancelWarning,
  resolveSellerNoticeLang,
} from "@/lib/support/notify-seller";

/** Ships dark. When false the job only counts and logs. */
export const AUTO_CANCEL_ENABLED = false;

export type AutoCancelOrder = {
  id?: string;
  status?: string | null;
  delivery_method?: string | null;
  deleted_at?: string | null;
  packed_at?: string | null;
  dispatch_by?: string | null;
  hasOpenDispute?: boolean;
};

export type AutoCancelRunResult = {
  wouldWarn: number;
  wouldCancel: number;
  warned: number;
  cancelled: number;
  buyerNoticesSent: number;
  failures: number;
  runSummary: string;
};

export type AutoCancelOptions = {
  now?: Date;
  businessIds?: string[];
  enabled?: boolean;
  cancelDeps?: CancelLateOrderDeps;
};

export function autoCancelCutoffYmd(dispatchBy: string): string {
  return addLondonWorkingDays(dispatchBy.slice(0, 10), 2);
}

/** First London day the order may be cancelled: the day after the cutoff. */
export function autoCancelDateYmd(dispatchBy: string): string {
  return addCalendarDays(autoCancelCutoffYmd(dispatchBy), 1);
}

/** Day before the cancel date: last chance to pack. */
export function autoCancelWarnDateYmd(dispatchBy: string): string {
  return autoCancelCutoffYmd(dispatchBy);
}

export function isAutoCancelCandidate(
  order: AutoCancelOrder,
  todayYmd: string,
): boolean {
  if (order.hasOpenDispute) return false;
  if (order.status !== ORDER_STATUS.PAID) return false;
  if (order.delivery_method !== "delivery") return false;
  if (order.deleted_at != null) return false;
  if (order.packed_at != null && String(order.packed_at).trim()) return false;
  const due =
    typeof order.dispatch_by === "string" && order.dispatch_by.trim()
      ? order.dispatch_by.slice(0, 10)
      : null;
  if (!due) return false;
  return todayYmd > autoCancelCutoffYmd(due);
}

export function isAutoCancelWarnDue(
  order: AutoCancelOrder,
  todayYmd: string,
): boolean {
  if (order.hasOpenDispute) return false;
  if (order.status !== ORDER_STATUS.PAID) return false;
  if (order.delivery_method !== "delivery") return false;
  if (order.deleted_at != null) return false;
  if (order.packed_at != null && String(order.packed_at).trim()) return false;
  const due =
    typeof order.dispatch_by === "string" && order.dispatch_by.trim()
      ? order.dispatch_by.slice(0, 10)
      : null;
  if (!due) return false;
  return todayYmd >= autoCancelWarnDateYmd(due);
}

export function warnedAtLeastOneWorkingDayEarlier(
  warnedAt: string,
  todayYmd: string,
): boolean {
  const warnedYmd = londonClock(new Date(warnedAt)).ymd;
  if (!warnedYmd || warnedYmd >= todayYmd) return false;
  return addLondonWorkingDays(warnedYmd, 1) <= todayYmd;
}

export function autoCancelWarningText(params: {
  lang: "en" | "fr";
  orderRef: string;
  packByDate: string;
}): string {
  if (params.lang === "fr") {
    return `La commande ${params.orderRef} n'a pas été emballée. Si elle n'est pas emballée d'ici ${params.packByDate} elle sera annulée et remboursée intégralement.`;
  }
  return `Order ${params.orderRef} has not been packed. If it is not packed by ${params.packByDate} it will be cancelled and refunded in full.`;
}

export function autoCancelBuyerText(params: {
  lang: "en" | "fr";
  orderRef: string;
  amountLabel: string;
}): string {
  if (params.lang === "fr") {
    return `Désolé, la commande ${params.orderRef} n'a pas été envoyée à temps par le vendeur, nous l'avons donc annulée. Votre remboursement intégral de ${params.amountLabel} est en route et peut prendre 5 à 10 jours ouvrés.`;
  }
  return `Sorry, order ${params.orderRef} was not sent by the seller in time, so we have cancelled it. Your full refund of ${params.amountLabel} is on its way and can take 5 to 10 working days.`;
}

export function autoCancelSellerText(params: {
  lang: "en" | "fr";
  orderRef: string;
}): string {
  if (params.lang === "fr") {
    return `La commande ${params.orderRef} a été annulée automatiquement parce qu'elle n'a pas été emballée à temps. Elle a été remboursée intégralement et le stock a été remis en vente.`;
  }
  return `Order ${params.orderRef} was cancelled automatically because it was not packed in time. It has been refunded in full and the stock returned.`;
}

function missingAutoCancelColumns(message: string | undefined): boolean {
  return Boolean(
    message && /auto_cancel_warned_at|auto_cancelled_at/i.test(message),
  );
}

type OrderRow = {
  id: string;
  order_ref: string;
  business_id: string;
  customer_id: string | null;
  thread_id: string | null;
  status: string | null;
  delivery_method: string | null;
  deleted_at: string | null;
  packed_at: string | null;
  dispatch_by: string | null;
  total_pence: number;
  delivery_fee_pence: number | null;
  auto_cancel_warned_at: string | null;
  auto_cancelled_at: string | null;
};

async function listShopOrders(
  admin: SupabaseClient,
  businessId: string,
  withAutoCols: boolean,
): Promise<OrderRow[]> {
  const cols = withAutoCols
    ? "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, packed_at, dispatch_by, total_pence, delivery_fee_pence, auto_cancel_warned_at, auto_cancelled_at"
    : "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, packed_at, dispatch_by, total_pence, delivery_fee_pence";
  const { data, error } = await admin
    .from("orders")
    .select(cols)
    .eq("business_id", businessId)
    .eq("delivery_method", "delivery")
    .is("deleted_at", null);
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as OrderRow[]).map((row) => ({
    ...row,
    auto_cancel_warned_at: row.auto_cancel_warned_at ?? null,
    auto_cancelled_at: row.auto_cancelled_at ?? null,
  }));
}

async function withDispute(
  admin: SupabaseClient,
  order: OrderRow,
): Promise<AutoCancelOrder> {
  const hasOpenDispute = await orderHasOpenDispute(admin, {
    businessId: order.business_id,
    orderId: order.id,
  });
  return { ...order, hasOpenDispute };
}

async function buyerAlreadyTold(
  admin: SupabaseClient,
  order: OrderRow,
): Promise<boolean> {
  if (!order.customer_id) return false;
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", order.customer_id)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(20);
  return (data ?? []).some((row) => {
    const text = String(row.normalised_text ?? "");
    return (
      text.includes(order.order_ref) &&
      (/was not sent by the seller in time/i.test(text) ||
        /n'a pas été envoyée à temps par le vendeur/i.test(text))
    );
  });
}

async function sendBuyerAutoCancel(params: {
  admin: SupabaseClient;
  order: OrderRow;
  amountLabel: string;
}): Promise<boolean> {
  if (!params.order.customer_id) return false;
  const { data: customer } = await params.admin
    .from("customers")
    .select("phone_e164")
    .eq("id", params.order.customer_id)
    .maybeSingle();
  const phone = customer?.phone_e164?.trim();
  if (!phone) return false;
  const lang = await getCustomerPreferredLanguage(
    params.admin,
    params.order.customer_id,
  );
  const text = autoCancelBuyerText({
    lang,
    orderRef: params.order.order_ref,
    amountLabel: params.amountLabel,
  });
  try {
    await sendWhatsAppMessage({
      businessId: params.order.business_id,
      toPhoneE164: phone,
      text,
      threadId: params.order.thread_id,
      customerId: params.order.customer_id,
      supabase: params.admin,
      template: {
        key: "order_late_auto_cancelled",
        variables: {
          orderRef: params.order.order_ref,
          amount: params.amountLabel,
        },
      },
    });
    return true;
  } catch (err) {
    console.error("[auto-cancel] buyer notice failed", {
      orderId: params.order.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function runAutoCancel(
  admin: SupabaseClient,
  options: AutoCancelOptions = {},
): Promise<AutoCancelRunResult> {
  const now = options.now ?? new Date();
  const todayYmd = londonClock(now).ymd;
  const enabled = options.enabled ?? AUTO_CANCEL_ENABLED;
  const noticeOpen = lateNoticeWindowOpen(now);
  const result: AutoCancelRunResult = {
    wouldWarn: 0,
    wouldCancel: 0,
    warned: 0,
    cancelled: 0,
    buyerNoticesSent: 0,
    failures: 0,
    runSummary: "",
  };

  const probe = await admin
    .from("orders")
    .select("auto_cancel_warned_at, auto_cancelled_at")
    .limit(1);
  const colsReady = !probe.error;
  if (probe.error && !missingAutoCancelColumns(probe.error.message)) {
    throw new Error(probe.error.message);
  }

  let shopQuery = admin.from("businesses").select("id").is("deleted_at", null);
  if (options.businessIds?.length) {
    shopQuery = shopQuery.in("id", options.businessIds);
  }
  const { data: shops, error: shopError } = await shopQuery;
  if (shopError) throw new Error(shopError.message);

  for (const shop of shops ?? []) {
    const businessId = shop.id as string;
    let orders: OrderRow[] = [];
    try {
      orders = await listShopOrders(admin, businessId, colsReady);
    } catch (err) {
      result.failures += 1;
      console.error("[auto-cancel] order lookup failed", {
        businessId,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    for (const order of orders) {
      try {
        const flagged = await withDispute(admin, order);

        if (
          enabled &&
          colsReady &&
          order.auto_cancelled_at &&
          noticeOpen &&
          !(await buyerAlreadyTold(admin, order))
        ) {
          const amountLabel = formatBuyerPaidAmount(
            buyerPaidTotalPence({
              total_pence: order.total_pence,
              delivery_fee_pence: order.delivery_fee_pence ?? 0,
            }),
          );
          const sent = await sendBuyerAutoCancel({
            admin,
            order,
            amountLabel,
          });
          if (sent) result.buyerNoticesSent += 1;
          else result.failures += 1;
        }

        if (order.auto_cancelled_at) continue;

        const warnDue =
          isAutoCancelWarnDue(flagged, todayYmd) && !order.auto_cancel_warned_at;
        const cancelDue =
          isAutoCancelCandidate(flagged, todayYmd) &&
          Boolean(order.auto_cancel_warned_at) &&
          warnedAtLeastOneWorkingDayEarlier(
            order.auto_cancel_warned_at as string,
            todayYmd,
          );

        if (!enabled) {
          if (warnDue) result.wouldWarn += 1;
          if (cancelDue) result.wouldCancel += 1;
          continue;
        }

        if (!colsReady) continue;

        if (warnDue) {
          const sellerLang = await resolveSellerNoticeLang(admin, businessId);
          const packBy = formatDispatchByDate(
            autoCancelWarnDateYmd(String(order.dispatch_by)),
            sellerLang,
          );
          const text = autoCancelWarningText({
            lang: sellerLang,
            orderRef: order.order_ref,
            packByDate: packBy,
          });
          const sent = await notifySellerOfAutoCancelWarning({
            businessId,
            orderRef: order.order_ref,
            packByDate: packBy,
            text,
            supabase: admin,
          });
          if (!sent.ok) {
            result.failures += 1;
            console.error("[auto-cancel] warning failed", {
              orderId: order.id,
              error: sent.error,
            });
            continue;
          }
          const { error } = await admin
            .from("orders")
            .update({ auto_cancel_warned_at: now.toISOString() })
            .eq("id", order.id)
            .is("auto_cancel_warned_at", null);
          if (error) {
            result.failures += 1;
            console.error("[auto-cancel] could not stamp warning", {
              orderId: order.id,
              error: error.message,
            });
          } else {
            result.warned += 1;
          }
          continue;
        }

        if (!cancelDue) continue;

        const cancelled = await cancelLateOrder(admin, order.id, {
          ...options.cancelDeps,
          now,
          todayYmd,
          reason: "auto",
        });
        if (!cancelled.ok) {
          result.failures += 1;
          console.error("[auto-cancel] cancel failed", {
            orderId: order.id,
            reason: cancelled.reason,
            error: cancelled.error,
          });
          continue;
        }

        const { error: stampError } = await admin
          .from("orders")
          .update({ auto_cancelled_at: now.toISOString() })
          .eq("id", order.id);
        if (stampError) {
          result.failures += 1;
          console.error("[auto-cancel] could not stamp auto_cancelled_at", {
            orderId: order.id,
            error: stampError.message,
          });
        }
        result.cancelled += 1;

        if (noticeOpen) {
          const sent = await sendBuyerAutoCancel({
            admin,
            order,
            amountLabel: cancelled.amountLabel,
          });
          if (sent) result.buyerNoticesSent += 1;
          else result.failures += 1;
        }
      } catch (err) {
        result.failures += 1;
        console.error("[auto-cancel] order failed", {
          orderId: order.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  result.runSummary = enabled
    ? `auto-cancel warned ${result.warned}, cancelled ${result.cancelled}, buyer notices ${result.buyerNoticesSent}, failures ${result.failures}`
    : `would warn ${result.wouldWarn}, would cancel ${result.wouldCancel}`;
  console.info(`[auto-cancel] ${result.runSummary}`);
  return result;
}
