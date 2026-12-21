/**
 * WhatsApp inbound hook for buyer late-order cancel (Step 34b-3c-1).
 * Runs before draft-reply handling. Unrelated messages are left unchanged.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { orderHasOpenDispute } from "@/lib/disputes/open-disputes";
import { getCustomerPreferredLanguage } from "@/lib/i18n/language";
import {
  CANCEL_CONFIRM_WINDOW_MS,
  alreadyDispatchedText,
  cancelAckText,
  couldNotCancelText,
  formatBuyerPaidAmount,
  isCancellableByBuyer,
  isConfirmKeyword,
  parseCancelKeyword,
  severalLateOrdersText,
  step1CancelPrompt,
  tryAgainInAMinuteText,
} from "@/lib/orders/buyer-cancel";
import {
  cancelLateOrder,
  type CancelLateOrderDeps,
} from "@/lib/orders/cancel-late-order";
import { londonClock } from "@/lib/orders/delivery-estimate";
import { buyerPaidTotalPence } from "@/lib/orders/refund-order";
import { ORDER_STATUS } from "@/lib/orders/status";

export type BuyerCancelInboundResult =
  | { handled: true; outcome: Record<string, unknown> }
  | { handled: false };

type InboundParams = {
  businessId: string;
  customerId: string;
  customerPhoneE164: string;
  threadId: string;
  messageText: string;
  supabase: SupabaseClient;
  now?: Date;
  todayYmd?: string;
  cancelDeps?: CancelLateOrderDeps;
};

type CancelOrderRow = {
  id: string;
  order_ref: string;
  status: string;
  delivery_method: string | null;
  deleted_at: string | null;
  dispatch_by: string | null;
  total_pence: number;
  delivery_fee_pence: number | null;
  cancel_requested_at: string | null;
};

function missingCancelColumns(message: string | undefined): boolean {
  return Boolean(
    message &&
      /cancel_requested_at|cancelled_late_at|restocked_at/i.test(message),
  );
}

async function replyBuyer(
  params: InboundParams,
  text: string,
): Promise<void> {
  await sendWhatsAppMessage({
    businessId: params.businessId,
    toPhoneE164: params.customerPhoneE164,
    text,
    threadId: params.threadId,
    customerId: params.customerId,
    supabase: params.supabase,
  });
}

async function loadBuyerOrders(
  params: InboundParams,
): Promise<CancelOrderRow[] | "missing"> {
  const { data, error } = await params.supabase
    .from("orders")
    .select(
      "id, order_ref, status, delivery_method, deleted_at, dispatch_by, total_pence, delivery_fee_pence, cancel_requested_at",
    )
    .eq("business_id", params.businessId)
    .eq("customer_id", params.customerId)
    .is("deleted_at", null);
  if (error) {
    if (missingCancelColumns(error.message)) return "missing";
    throw new Error(error.message);
  }
  return (data ?? []) as CancelOrderRow[];
}

async function withDisputeFlag(
  supabase: SupabaseClient,
  businessId: string,
  order: CancelOrderRow,
  todayYmd: string,
): Promise<boolean> {
  const hasOpenDispute = await orderHasOpenDispute(supabase, {
    businessId,
    orderId: order.id,
  });
  return isCancellableByBuyer(
    {
      status: order.status,
      delivery_method: order.delivery_method,
      deleted_at: order.deleted_at,
      dispatch_by: order.dispatch_by,
      hasOpenDispute,
    },
    todayYmd,
  );
}

function withinConfirmWindow(
  requestedAt: string | null,
  now: Date,
): boolean {
  if (!requestedAt) return false;
  const at = Date.parse(requestedAt);
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at <= CANCEL_CONFIRM_WINDOW_MS && at <= now.getTime() + 60_000;
}

async function startStep1(
  params: InboundParams,
  order: CancelOrderRow,
  lang: "en" | "fr",
  now: Date,
): Promise<BuyerCancelInboundResult> {
  const { error } = await params.supabase
    .from("orders")
    .update({ cancel_requested_at: now.toISOString() })
    .eq("id", order.id)
    .eq("customer_id", params.customerId)
    .eq("business_id", params.businessId);
  if (error) {
    if (missingCancelColumns(error.message)) return { handled: false };
    throw new Error(error.message);
  }
  const totalLabel = formatBuyerPaidAmount(
    buyerPaidTotalPence({
      total_pence: order.total_pence,
      delivery_fee_pence: order.delivery_fee_pence ?? 0,
    }),
  );
  const text = step1CancelPrompt({
    lang,
    orderRef: order.order_ref,
    totalLabel,
  });
  await replyBuyer(params, text);
  return {
    handled: true,
    outcome: { replyAction: "late_cancel_step1", orderRef: order.order_ref },
  };
}

export async function tryHandleBuyerLateCancel(
  params: InboundParams,
): Promise<BuyerCancelInboundResult> {
  const cancel = parseCancelKeyword(params.messageText);
  const confirm = isConfirmKeyword(params.messageText);
  if (!cancel && !confirm) return { handled: false };

  const now = params.now ?? new Date();
  const todayYmd = params.todayYmd ?? londonClock(now).ymd;
  const lang = await getCustomerPreferredLanguage(
    params.supabase,
    params.customerId,
  );

  const orders = await loadBuyerOrders(params);
  if (orders === "missing") return { handled: false };

  if (cancel) {
    if (cancel.orderRef) {
      const match = orders.find(
        (row) => row.order_ref.toUpperCase() === cancel.orderRef,
      );
      if (!match) return { handled: false };
      const ok = await withDisputeFlag(
        params.supabase,
        params.businessId,
        match,
        todayYmd,
      );
      if (!ok) return { handled: false };
      return startStep1(params, match, lang, now);
    }

    const cancellable: CancelOrderRow[] = [];
    for (const row of orders) {
      if (
        await withDisputeFlag(
          params.supabase,
          params.businessId,
          row,
          todayYmd,
        )
      ) {
        cancellable.push(row);
      }
    }
    if (cancellable.length === 0) return { handled: false };
    if (cancellable.length > 1) {
      const text = severalLateOrdersText({
        lang,
        orderRefs: cancellable.map((row) => row.order_ref),
      });
      await replyBuyer(params, text);
      return {
        handled: true,
        outcome: {
          replyAction: "late_cancel_need_ref",
          orderRefs: cancellable.map((row) => row.order_ref),
        },
      };
    }
    return startStep1(params, cancellable[0]!, lang, now);
  }

  const pending = orders
    .filter((row) => withinConfirmWindow(row.cancel_requested_at, now))
    .sort((a, b) =>
      String(b.cancel_requested_at).localeCompare(String(a.cancel_requested_at)),
    );
  if (pending.length === 0) return { handled: false };

  for (const row of pending) {
    const ok = await withDisputeFlag(
      params.supabase,
      params.businessId,
      row,
      todayYmd,
    );
    if (!ok) continue;

    const result = await cancelLateOrder(params.supabase, row.id, {
      ...params.cancelDeps,
      now,
      todayYmd,
    });
    if (!result.ok && result.reason === "busy") {
      await replyBuyer(params, tryAgainInAMinuteText(lang));
      return {
        handled: true,
        outcome: { replyAction: "late_cancel_busy", orderRef: row.order_ref },
      };
    }
    if (!result.ok && result.reason === "not_cancellable") {
      const { data: fresh } = await params.supabase
        .from("orders")
        .select("status, order_ref")
        .eq("id", row.id)
        .maybeSingle();
      if (fresh?.status === ORDER_STATUS.DISPATCHED) {
        await replyBuyer(
          params,
          alreadyDispatchedText({
            lang,
            orderRef: String(fresh.order_ref ?? row.order_ref),
          }),
        );
        return {
          handled: true,
          outcome: {
            replyAction: "late_cancel_dispatched",
            orderRef: row.order_ref,
          },
        };
      }
      return { handled: false };
    }
    if (!result.ok) {
      await replyBuyer(params, couldNotCancelText(lang));
      return {
        handled: true,
        outcome: {
          replyAction: "late_cancel_failed",
          orderRef: row.order_ref,
        },
      };
    }

    await replyBuyer(
      params,
      cancelAckText({
        lang,
        orderRef: result.orderRef,
        amountLabel: result.amountLabel,
      }),
    );
    return {
      handled: true,
      outcome: {
        replyAction: "late_cancel_done",
        orderRef: result.orderRef,
        amountPence: result.amountPence,
      },
    };
  }

  const dispatched = pending.find(
    (row) => row.status === ORDER_STATUS.DISPATCHED,
  );
  if (dispatched) {
    await replyBuyer(
      params,
      alreadyDispatchedText({ lang, orderRef: dispatched.order_ref }),
    );
    return {
      handled: true,
      outcome: {
        replyAction: "late_cancel_dispatched",
        orderRef: dispatched.order_ref,
      },
    };
  }

  return { handled: false };
}
