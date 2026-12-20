/**
 * Step 34b-3a — remind sellers to pack paid delivery orders.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  AUTO_BUY_UNPACKED_AFTER_REMINDER,
  cutoffClock,
  isReminder1Order,
  isReminder2Order,
  reminder1Due,
  reminder2Due,
  type PackReminderOrder,
} from "@/lib/orders/pack-reminder-schedule";
import { londonClock, parseDispatchSchedule } from "@/lib/orders/delivery-estimate";
import { resolvePackLang, type PackLang } from "@/lib/orders/pack-copy";
import { publicAppOrigin } from "@/lib/storefront/url";
import {
  notifySellerOfPackReminder,
  type SellerNotifyResult,
} from "@/lib/support/notify-seller";

export type PackRemindersResult = {
  shopsChecked: number;
  reminder1Sent: number;
  reminder2Sent: number;
  ordersCovered: number;
  notifyFailures: number;
};

type ShopRow = {
  id: string;
  auto_labels_enabled?: boolean | null;
  dispatch_days?: unknown;
  dispatch_cutoff_hour?: unknown;
  dispatch_handling_days?: unknown;
};

type OrderRow = PackReminderOrder & {
  id: string;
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
  autoBuyNudge: boolean;
}): string {
  const cutoff = cutoffClock(params.cutoffHour);
  const n = params.orderCount;
  if (params.kind === "reminder") {
    return params.lang === "fr"
      ? `${n} commande${n === 1 ? "" : "s"} encore à emballer avant votre heure limite de ${cutoff} : ${params.url}`
      : `${n} orders still to pack before your ${cutoff} cut-off: ${params.url}`;
  }
  const base =
    params.lang === "fr"
      ? `${n} commande${n === 1 ? "" : "s"} ${n === 1 ? "est" : "sont"} en retard. Veuillez les emballer aujourd'hui : ${params.url}`
      : `${n} orders are late. Please pack them today: ${params.url}`;
  if (!params.autoBuyNudge) return base;
  const nudge =
    params.lang === "fr"
      ? `Si vous ne faites rien, nous achèterons les étiquettes automatiquement à ${cutoff} en utilisant les tailles de colis payées par l'acheteur. Pour arrêter cela, désactivez les étiquettes automatiques dans Réglages.`
      : `If you do nothing, we will buy the labels automatically at ${cutoff} using the parcel sizes the buyer paid for. To stop this, turn off automatic labels in Settings.`;
  return `${base} ${nudge}`;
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

export async function runPackReminders(
  admin: SupabaseClient,
  options: {
    now?: Date;
    businessIds?: string[];
    notify?: typeof notifySellerOfPackReminder;
    autoBuyUnpackedAfterReminder?: boolean;
  } = {},
): Promise<PackRemindersResult> {
  const now = options.now ?? new Date();
  const notify = options.notify ?? notifySellerOfPackReminder;
  const autoBuyFlag =
    options.autoBuyUnpackedAfterReminder ?? AUTO_BUY_UNPACKED_AFTER_REMINDER;
  const todayYmd = londonClock(now).ymd;
  const counts: PackRemindersResult = {
    shopsChecked: 0,
    reminder1Sent: 0,
    reminder2Sent: 0,
    ordersCovered: 0,
    notifyFailures: 0,
  };

  let shopQuery = admin
    .from("businesses")
    .select(
      "id, auto_labels_enabled, dispatch_days, dispatch_cutoff_hour, dispatch_handling_days",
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

  for (const shop of (shops ?? []) as ShopRow[]) {
    try {
      const schedule = parseDispatchSchedule(shop);
      const due1 = reminder1Due(now, schedule);
      const due2 = reminder2Due(now, schedule);
      if (!due1 && !due2) continue;

      counts.shopsChecked += 1;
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
          autoBuyNudge: false,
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
          autoBuyNudge:
            autoBuyFlag && shop.auto_labels_enabled !== false,
          counts,
        });
      }
    } catch (err) {
      console.error("[pack-reminders] shop failed", {
        businessId: shop.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return counts;
}

async function listShopOrders(
  admin: SupabaseClient,
  businessId: string,
): Promise<OrderRow[]> {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, status, delivery_method, packed_at, deleted_at, dispatch_by, pack_reminder_1_at, pack_reminder_2_at",
    )
    .eq("business_id", businessId)
    .eq("status", "PAID")
    .eq("delivery_method", "delivery")
    .is("packed_at", null)
    .is("deleted_at", null);
  if (error) {
    throw new Error(`pack-reminders order lookup failed: ${error.message}`);
  }
  return (data ?? []) as OrderRow[];
}

async function sendShopReminder(params: {
  admin: SupabaseClient;
  shop: ShopRow;
  kind: "reminder" | "overdue";
  orders: OrderRow[];
  now: Date;
  notify: typeof notifySellerOfPackReminder;
  autoBuyNudge: boolean;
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
    autoBuyNudge: params.autoBuyNudge,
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
