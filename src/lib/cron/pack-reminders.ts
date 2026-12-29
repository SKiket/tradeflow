/**
 * Step 34b-3a — remind sellers to pack paid delivery orders.
 * Step 34b-3b — tell the buyer the truth when a paid delivery is late,
 * and refresh the buyer-facing estimate. Never auto-buy unpacked orders.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { isInServiceWindow } from "@/lib/channels/service-window";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  isTemplatesEnabled,
  lookupApprovedTemplate,
} from "@/lib/channels/templates/lookup";
import {
  cutoffClock,
  isReminder1Order,
  isReminder2Order,
  reminder1Due,
  reminder2Due,
  type PackReminderOrder,
} from "@/lib/orders/pack-reminder-schedule";
import {
  formatEstimateWindow,
  londonClock,
  parseDispatchSchedule,
} from "@/lib/orders/delivery-estimate";
import {
  LATE_NOTICE_OFFERS_CANCEL,
  MAX_LATE_NOTICE_ATTEMPTS,
  isLateUndispatched,
  lateNoticeText,
  lateNoticeWindowOpen,
  revisedEstimate,
} from "@/lib/orders/late-notice";
import { resolvePackLang, type PackLang } from "@/lib/orders/pack-copy";
import { resolveLang } from "@/lib/i18n";
import { publicAppOrigin, trackingUrl } from "@/lib/storefront/url";
import { loadTrackingToken } from "@/lib/tracking/token";
import {
  notifySellerOfPackReminder,
  type SellerNotifyResult,
} from "@/lib/support/notify-seller";
import { runAutoCancel } from "@/lib/orders/auto-cancel";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export type PackRemindersResult = {
  shopsChecked: number;
  reminder1Sent: number;
  reminder2Sent: number;
  ordersCovered: number;
  notifyFailures: number;
  lateNoticesSent: number;
  lateNoticeFailures: number;
  estimatesRefreshed: number;
  runSummary?: string;
};

type ShopRow = {
  id: string;
  name?: string | null;
  auto_labels_enabled?: boolean | null;
  dispatch_days?: unknown;
  dispatch_cutoff_hour?: unknown;
  dispatch_handling_days?: unknown;
};

type OrderRow = PackReminderOrder & {
  id: string;
};

type LateOrderRow = {
  id: string;
  order_ref: string;
  status: string | null;
  delivery_method: string | null;
  deleted_at: string | null;
  dispatch_by: string | null;
  packed_at?: string | null;
  delivery_service?: string | null;
  estimated_delivery_from?: string | null;
  estimated_delivery_to?: string | null;
  late_notice_at?: string | null;
  late_notice_attempts?: number | null;
  customer_id: string | null;
  thread_id?: string | null;
};

export type LateNoticeSendParams = {
  admin: SupabaseClient;
  businessId: string;
  order: LateOrderRow;
  shopName: string;
  lang: "en" | "fr";
  text: string;
  window: string;
  url: string;
};

export type LateNoticeSendResult = {
  ok: boolean;
  text?: string;
  error?: string;
};

function toPackUrl(): string {
  return `${publicAppOrigin()}/dashboard/orders?status=to_pack`;
}

export function packReminderText(params: {
  kind: "reminder" | "overdue";
  lang: PackLang;
  orderCount: number;
  cutoffHour: number;
  url: string;
}): string {
  const cutoff = cutoffClock(params.cutoffHour);
  const n = params.orderCount;
  if (params.kind === "reminder") {
    return params.lang === "fr"
      ? `${n} commande${n === 1 ? "" : "s"} encore à emballer avant votre heure limite de ${cutoff} : ${params.url}`
      : `${n} orders still to pack before your ${cutoff} cut-off: ${params.url}`;
  }
  return params.lang === "fr"
    ? `${n} commande${n === 1 ? "" : "s"} ${n === 1 ? "est" : "sont"} en retard. Veuillez les emballer aujourd'hui : ${params.url}`
    : `${n} orders are late. Please pack them today: ${params.url}`;
}

async function sellerLang(
  admin: SupabaseClient,
  businessId: string,
): Promise<PackLang> {
  const raw = await getBusinessSellerLanguage(admin, businessId);
  if (raw) return resolvePackLang(raw);
  const { data: business } = await admin
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", businessId)
    .maybeSingle();
  const phone = business?.seller_whatsapp_phone_e164?.trim();
  if (!phone) return "en";
  const { data: customer } = await admin
    .from("customers")
    .select("preferred_language")
    .eq("business_id", businessId)
    .eq("phone_e164", phone)
    .maybeSingle();
  return resolvePackLang(
    typeof customer?.preferred_language === "string"
      ? customer.preferred_language
      : null,
  );
}

export async function sendBuyerLateNotice(
  params: LateNoticeSendParams,
): Promise<LateNoticeSendResult> {
  if (!params.order.customer_id) {
    return { ok: false, error: "no_customer", text: params.text };
  }
  const { data: customer, error } = await params.admin
    .from("customers")
    .select("id, phone_e164, preferred_language, last_customer_message_at")
    .eq("id", params.order.customer_id)
    .eq("business_id", params.businessId)
    .maybeSingle();
  if (error || !customer?.phone_e164) {
    return {
      ok: false,
      error: error?.message ?? "no_buyer_phone",
      text: params.text,
    };
  }

  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer.last_customer_message_at as string | null) ?? null,
  });
  if (!inWindow) {
    if (!isTemplatesEnabled()) {
      return { ok: false, error: "outside_window", text: params.text };
    }
    const approved = await lookupApprovedTemplate({
      supabase: params.admin,
      key: "order_delayed",
      language: params.lang,
      businessId: params.businessId,
    });
    if (!approved) {
      return { ok: false, error: "template_unapproved", text: params.text };
    }
  }

  try {
    await sendWhatsAppMessage({
      businessId: params.businessId,
      toPhoneE164: customer.phone_e164 as string,
      text: params.text,
      threadId: params.order.thread_id ?? undefined,
      customerId: customer.id as string,
      supabase: params.admin,
      templateLanguage: params.lang,
      template: {
        key: "order_delayed",
        variables: {
          orderRef: params.order.order_ref,
          shopName: params.shopName,
          window: params.window,
          url: params.url,
        },
      },
    });
    return { ok: true, text: params.text };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      text: params.text,
    };
  }
}

export async function runPackReminders(
  admin: SupabaseClient,
  options: {
    now?: Date;
    businessIds?: string[];
    notify?: typeof notifySellerOfPackReminder;
    sendLateNotice?: typeof sendBuyerLateNotice;
    lateNoticeOffersCancel?: boolean;
    autoCancelEnabled?: boolean;
  } = {},
): Promise<PackRemindersResult> {
  const now = options.now ?? new Date();
  const notify = options.notify ?? notifySellerOfPackReminder;
  const sendLateNotice = options.sendLateNotice ?? sendBuyerLateNotice;
  const offersCancel =
    options.lateNoticeOffersCancel ?? LATE_NOTICE_OFFERS_CANCEL;
  const todayYmd = londonClock(now).ymd;
  const noticeOpen = lateNoticeWindowOpen(now);
  const counts: PackRemindersResult = {
    shopsChecked: 0,
    reminder1Sent: 0,
    reminder2Sent: 0,
    ordersCovered: 0,
    notifyFailures: 0,
    lateNoticesSent: 0,
    lateNoticeFailures: 0,
    estimatesRefreshed: 0,
  };

  let shopQuery = admin
    .from("businesses")
    .select(
      "id, name, auto_labels_enabled, dispatch_days, dispatch_cutoff_hour, dispatch_handling_days",
    )
    .is("deleted_at", null);
  if (options.businessIds?.length) {
    shopQuery = shopQuery.in("id", options.businessIds);
  }
  const { data: shops, error: shopError } = await shopQuery;
  if (shopError) {
    if (/auto_labels_enabled|pack_reminder_/i.test(shopError.message)) {
      console.warn("[pack-reminders] migration not applied yet", shopError.message);
      return counts;
    }
    throw new Error(`pack-reminders shop lookup failed: ${shopError.message}`);
  }

  const lateReady = await lateNoticeColumnsReady(admin);

  for (const shop of (shops ?? []) as ShopRow[]) {
    counts.shopsChecked += 1;
    try {
      const schedule = parseDispatchSchedule(shop);
      const due1 = reminder1Due(now, schedule);
      const due2 = reminder2Due(now, schedule);
      if (due1 || due2) {
        const orders = await listShopOrders(admin, shop.id);
        if (due1) {
          const selected = orders.filter((order) =>
            isReminder1Order(order, todayYmd),
          );
          await sendShopReminder({
            admin,
            shop,
            kind: "reminder",
            orders: selected,
            now,
            notify,
            counts,
          });
        }
        if (due2) {
          const selected = orders.filter((order) =>
            isReminder2Order(order, todayYmd),
          );
          await sendShopReminder({
            admin,
            shop,
            kind: "overdue",
            orders: selected,
            now,
            notify,
            counts,
          });
        }
      }
    } catch (err) {
      console.error("[pack-reminders] shop reminders failed", {
        businessId: shop.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if (!lateReady) continue;
    try {
      await runShopLateNotices({
        admin,
        shop,
        now,
        todayYmd,
        noticeOpen,
        sendLateNotice,
        offersCancel,
        counts,
      });
    } catch (err) {
      console.error("[pack-reminders] shop late notices failed", {
        businessId: shop.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  try {
    const auto = await runAutoCancel(admin, {
      now,
      businessIds: options.businessIds,
      enabled: options.autoCancelEnabled,
    });
    counts.runSummary = auto.runSummary;
  } catch (err) {
    console.error("[pack-reminders] auto-cancel failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    counts.runSummary = "auto-cancel failed";
  }

  return counts;
}

async function lateNoticeColumnsReady(admin: SupabaseClient): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("late_notice_at, late_notice_attempts")
    .limit(1);
  if (error) {
    console.warn("[pack-reminders] late notice migration not applied yet", {
      message: error.message,
    });
    return false;
  }
  return true;
}

export async function listShopOrders(
  admin: SupabaseClient,
  businessId: string,
): Promise<OrderRow[]> {
  const { rows, error } = await fetchAllRows<OrderRow>((from, to) =>
    admin
      .from("orders")
      .select(
        "id, status, delivery_method, packed_at, deleted_at, dispatch_by, pack_reminder_1_at, pack_reminder_2_at",
      )
      .eq("business_id", businessId)
      .eq("status", "PAID")
      .eq("delivery_method", "delivery")
      .is("packed_at", null)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) {
    throw new Error(`pack-reminders order lookup failed: ${error}`);
  }
  return rows;
}

export async function listLateOrders(
  admin: SupabaseClient,
  businessId: string,
): Promise<LateOrderRow[]> {
  const { rows, error } = await fetchAllRows<LateOrderRow>((from, to) =>
    admin
      .from("orders")
      .select(
        "id, order_ref, status, delivery_method, deleted_at, dispatch_by, packed_at, delivery_service, estimated_delivery_from, estimated_delivery_to, late_notice_at, late_notice_attempts, customer_id, thread_id",
      )
      .eq("business_id", businessId)
      .eq("status", "PAID")
      .eq("delivery_method", "delivery")
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) {
    throw new Error(`late-notice order lookup failed: ${error}`);
  }
  return rows;
}

async function runShopLateNotices(params: {
  admin: SupabaseClient;
  shop: ShopRow;
  now: Date;
  todayYmd: string;
  noticeOpen: boolean;
  sendLateNotice: typeof sendBuyerLateNotice;
  offersCancel: boolean;
  counts: PackRemindersResult;
}): Promise<void> {
  const schedule = parseDispatchSchedule(params.shop);
  const shopName = params.shop.name?.trim() || "Shop";
  const orders = await listLateOrders(params.admin, params.shop.id);

  for (const order of orders) {
    if (!isLateUndispatched(order, params.todayYmd)) continue;

    const estimate = revisedEstimate({
      now: params.now,
      schedule,
      service: order.delivery_service,
    });
    const currentFrom = ymdOrNull(order.estimated_delivery_from);
    const currentTo = ymdOrNull(order.estimated_delivery_to);
    if (currentFrom !== estimate.from || currentTo !== estimate.to) {
      const { error } = await params.admin
        .from("orders")
        .update({
          estimated_delivery_from: estimate.from,
          estimated_delivery_to: estimate.to,
        })
        .eq("id", order.id)
        .eq("business_id", params.shop.id);
      if (error) {
        console.warn("[pack-reminders] could not refresh estimate", {
          orderId: order.id,
          error: error.message,
        });
      } else {
        params.counts.estimatesRefreshed += 1;
        order.estimated_delivery_from = estimate.from;
        order.estimated_delivery_to = estimate.to;
      }
    }

    if (!params.noticeOpen) continue;
    if (order.late_notice_at) continue;
    const attempts = Number(order.late_notice_attempts ?? 0);
    if (attempts >= MAX_LATE_NOTICE_ATTEMPTS) continue;

    try {
      const lang = await buyerLang(params.admin, order.customer_id);
      const window = formatEstimateWindow(estimate.from, estimate.to, lang);
      const url = trackingUrl(
        order.order_ref,
        await loadTrackingToken(params.admin, order.id),
      );
      const text = lateNoticeText({
        lang,
        orderRef: order.order_ref,
        shopName,
        window,
        url,
        offersCancel: params.offersCancel,
      });
      const sent = await params.sendLateNotice({
        admin: params.admin,
        businessId: params.shop.id,
        order,
        shopName,
        lang,
        text,
        window,
        url,
      });
      if (sent.ok) {
        const { error } = await params.admin
          .from("orders")
          .update({ late_notice_at: params.now.toISOString() })
          .eq("id", order.id)
          .eq("business_id", params.shop.id)
          .is("late_notice_at", null);
        if (error) {
          params.counts.lateNoticeFailures += 1;
          console.warn("[pack-reminders] could not stamp late notice", {
            orderId: order.id,
            error: error.message,
          });
        } else {
          params.counts.lateNoticesSent += 1;
        }
      } else {
        params.counts.lateNoticeFailures += 1;
        await bumpLateNoticeAttempts(params.admin, order.id, attempts);
      }
    } catch (err) {
      params.counts.lateNoticeFailures += 1;
      await bumpLateNoticeAttempts(params.admin, order.id, attempts);
      console.error("[pack-reminders] late notice failed", {
        orderId: order.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

async function buyerLang(
  admin: SupabaseClient,
  customerId: string | null,
): Promise<"en" | "fr"> {
  if (!customerId) return "en";
  const { data } = await admin
    .from("customers")
    .select("preferred_language")
    .eq("id", customerId)
    .maybeSingle();
  return resolveLang(
    typeof data?.preferred_language === "string"
      ? data.preferred_language
      : null,
  );
}

async function bumpLateNoticeAttempts(
  admin: SupabaseClient,
  orderId: string,
  prior: number,
): Promise<void> {
  const { error } = await admin
    .from("orders")
    .update({ late_notice_attempts: prior + 1 })
    .eq("id", orderId);
  if (error) {
    console.warn("[pack-reminders] could not bump late notice attempts", {
      orderId,
      error: error.message,
    });
  }
}

function ymdOrNull(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  return value.slice(0, 10);
}

async function sendShopReminder(params: {
  admin: SupabaseClient;
  shop: ShopRow;
  kind: "reminder" | "overdue";
  orders: OrderRow[];
  now: Date;
  notify: typeof notifySellerOfPackReminder;
  counts: PackRemindersResult;
}): Promise<void> {
  if (!params.orders.length) return;
  const lang = await sellerLang(params.admin, params.shop.id);
  const schedule = parseDispatchSchedule(params.shop);
  const url = toPackUrl();
  const text = packReminderText({
    kind: params.kind,
    lang,
    orderCount: params.orders.length,
    cutoffHour: schedule.cutoffHour,
    url,
  });

  let notified: SellerNotifyResult;
  try {
    notified = await params.notify({
      businessId: params.shop.id,
      lang,
      kind: params.kind,
      orderCount: params.orders.length,
      cutoffHour: schedule.cutoffHour,
      text,
      dashboardUrl: url,
      supabase: params.admin,
    });
  } catch (err) {
    params.counts.notifyFailures += 1;
    console.error("[pack-reminders] notify failed", {
      businessId: params.shop.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  if (!notified.ok) {
    params.counts.notifyFailures += 1;
    return;
  }

  const stamp = params.now.toISOString();
  const column =
    params.kind === "reminder" ? "pack_reminder_1_at" : "pack_reminder_2_at";
  const { error } = await params.admin
    .from("orders")
    .update({ [column]: stamp })
    .in(
      "id",
      params.orders.map((order) => order.id),
    )
    .is(column, null);
  if (error) {
    console.warn("[pack-reminders] could not stamp reminder", {
      businessId: params.shop.id,
      error: error.message,
    });
    return;
  }

  if (params.kind === "reminder") params.counts.reminder1Sent += 1;
  else params.counts.reminder2Sent += 1;
  params.counts.ordersCovered += params.orders.length;
}
