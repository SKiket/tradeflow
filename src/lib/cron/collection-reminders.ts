/**
 * Step 54c — buyer collection reminder, then a seller prompt after collect_by.
 * Never cancels or refunds. Orders with collect_by NULL are ignored.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendWhatsAppMessage } from "@/lib/channels/send/twilio-whatsapp";
import { isInServiceWindow } from "@/lib/channels/service-window";
import {
  isTemplatesEnabled,
  lookupApprovedTemplate,
} from "@/lib/channels/templates/lookup";
import { resolveLang } from "@/lib/i18n";
import {
  collectionOverdueSellerText,
  collectionReminderText,
  isCollectionOverdueDue,
  isCollectionReminderDue,
} from "@/lib/orders/collection-reminders";
import { collectionReminderTemplate } from "@/lib/orders/collection-templates";
import { collectByOrNull, formatCollectBy } from "@/lib/orders/collect-window";
import { sellerOrderUrl } from "@/lib/orders/seller-new-order-alert";
import { trackingUrl } from "@/lib/storefront/url";
import { resolveSellerNoticeLang } from "@/lib/support/notify-seller";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { loadTrackingToken } from "@/lib/tracking/token";

export type CollectionRemindersResult = {
  shopsChecked: number;
  remindersSent: number;
  overdueSent: number;
  skippedUnapproved: number;
  failures: number;
};

type OrderRow = {
  id: string;
  order_ref: string;
  business_id: string;
  customer_id: string | null;
  thread_id: string | null;
  status: string | null;
  delivery_method: string | null;
  deleted_at: string | null;
  ready_for_collection_at: string | null;
  collect_by: string | null;
  collect_reminder_sent_at: string | null;
  collect_overdue_notified_at: string | null;
};

export async function runCollectionReminders(
  admin: SupabaseClient,
  options: {
    now?: Date;
    businessIds?: string[];
  } = {},
): Promise<CollectionRemindersResult> {
  const now = options.now ?? new Date();
  const counts: CollectionRemindersResult = {
    shopsChecked: 0,
    remindersSent: 0,
    overdueSent: 0,
    skippedUnapproved: 0,
    failures: 0,
  };

  const ready = await columnsReady(admin);
  if (!ready) return counts;

  let shopQuery = admin.from("businesses").select("id").is("deleted_at", null);
  if (options.businessIds?.length) {
    shopQuery = shopQuery.in("id", options.businessIds);
  }
  const { data: shops, error: shopError } = await shopQuery;
  if (shopError) {
    throw new Error(`collection-reminders shop lookup failed: ${shopError.message}`);
  }

  let reminderSkipWarned = false;
  let overdueSkipWarned = false;

  for (const shop of shops ?? []) {
    counts.shopsChecked += 1;
    const businessId = shop.id as string;
    try {
      const orders = await listShopOrders(admin, businessId);
      for (const order of orders) {
        if (isCollectionReminderDue(order, now)) {
          const sent = await sendBuyerReminder(admin, order);
          if (sent === "sent") {
            const stamped = await stamp(
              admin,
              order.id,
              businessId,
              "collect_reminder_sent_at",
              now,
            );
            if (stamped) counts.remindersSent += 1;
            else counts.failures += 1;
          } else if (sent === "unapproved") {
            counts.skippedUnapproved += 1;
            if (!reminderSkipWarned) {
              reminderSkipWarned = true;
              console.warn(
                "[collection-reminders] buyer reminder skipped: template order_collection_reminder is not approved",
              );
            }
          } else {
            counts.failures += 1;
          }
        }

        if (isCollectionOverdueDue(order, now)) {
          const sent = await sendSellerOverdue(admin, order);
          if (sent === "sent") {
            const stamped = await stamp(
              admin,
              order.id,
              businessId,
              "collect_overdue_notified_at",
              now,
            );
            if (stamped) counts.overdueSent += 1;
            else counts.failures += 1;
          } else if (sent === "unapproved") {
            counts.skippedUnapproved += 1;
            if (!overdueSkipWarned) {
              overdueSkipWarned = true;
              console.warn(
                "[collection-reminders] seller overdue skipped: template seller_collection_overdue is not approved",
              );
            }
          } else {
            counts.failures += 1;
          }
        }
      }
    } catch (err) {
      counts.failures += 1;
      console.error("[collection-reminders] shop failed", {
        businessId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return counts;
}

async function columnsReady(admin: SupabaseClient): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select(
      "collect_by, collect_reminder_sent_at, collect_overdue_notified_at, ready_for_collection_at",
    )
    .limit(1);
  if (error) {
    console.warn("[collection-reminders] migration not applied yet", {
      message: error.message,
    });
    return false;
  }
  return true;
}

async function listShopOrders(
  admin: SupabaseClient,
  businessId: string,
): Promise<OrderRow[]> {
  const { rows, error } = await fetchAllRows<OrderRow>((from, to) =>
    admin
      .from("orders")
      .select(
        "id, order_ref, business_id, customer_id, thread_id, status, delivery_method, deleted_at, ready_for_collection_at, collect_by, collect_reminder_sent_at, collect_overdue_notified_at",
      )
      .eq("business_id", businessId)
      .eq("status", "PAID")
      .eq("delivery_method", "collect")
      .not("ready_for_collection_at", "is", null)
      .not("collect_by", "is", null)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) {
    throw new Error(`collection-reminders order lookup failed: ${error}`);
  }
  return rows;
}

async function stamp(
  admin: SupabaseClient,
  orderId: string,
  businessId: string,
  column: "collect_reminder_sent_at" | "collect_overdue_notified_at",
  now: Date,
): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .update({ [column]: now.toISOString() })
    .eq("id", orderId)
    .eq("business_id", businessId)
    .is(column, null);
  if (error) {
    console.warn("[collection-reminders] could not stamp", {
      orderId,
      column,
      error: error.message,
    });
    return false;
  }
  return true;
}

async function sendBuyerReminder(
  admin: SupabaseClient,
  order: OrderRow,
): Promise<"sent" | "unapproved" | "failed"> {
  if (!order.customer_id) return "failed";
  const collectBy = collectByOrNull(order.collect_by);
  if (!collectBy) return "failed";

  const { data: customer, error } = await admin
    .from("customers")
    .select("id, phone_e164, preferred_language, last_customer_message_at")
    .eq("id", order.customer_id)
    .eq("business_id", order.business_id)
    .maybeSingle();
  if (error || !customer?.phone_e164) return "failed";

  const lang = resolveLang(
    typeof customer.preferred_language === "string"
      ? customer.preferred_language
      : null,
  );
  const date = formatCollectBy(collectBy, lang);
  const trackingToken = await loadTrackingToken(admin, order.id);
  const text = collectionReminderText({
    lang,
    orderRef: order.order_ref,
    collectBy,
    url: trackingUrl(order.order_ref, trackingToken),
  });
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer.last_customer_message_at as string | null) ?? null,
  });

  const template = await collectionReminderTemplate(admin, {
    businessId: order.business_id,
    lang,
    orderRef: order.order_ref,
    date,
    url: trackingUrl(order.order_ref, trackingToken),
  });

  if (!inWindow) {
    if (!isTemplatesEnabled()) return "unapproved";
    const approved = await lookupApprovedTemplate({
      supabase: admin,
      key: template.key,
      language: lang,
      businessId: order.business_id,
    });
    if (!approved) return "unapproved";
  }

  try {
    await sendWhatsAppMessage({
      businessId: order.business_id,
      toPhoneE164: customer.phone_e164 as string,
      text,
      threadId: order.thread_id ?? undefined,
      customerId: customer.id as string,
      supabase: admin,
      templateLanguage: lang,
      template,
    });
    return "sent";
  } catch (err) {
    console.error("[collection-reminders] buyer reminder failed", {
      orderId: order.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return "failed";
  }
}

async function sendSellerOverdue(
  admin: SupabaseClient,
  order: OrderRow,
): Promise<"sent" | "unapproved" | "failed"> {
  const collectBy = collectByOrNull(order.collect_by);
  if (!collectBy) return "failed";

  const { data: business, error } = await admin
    .from("businesses")
    .select("seller_whatsapp_phone_e164")
    .eq("id", order.business_id)
    .maybeSingle();
  if (error) return "failed";
  const sellerPhone = business?.seller_whatsapp_phone_e164?.trim();
  if (!sellerPhone) return "failed";

  const lang = await resolveSellerNoticeLang(admin, order.business_id);
  const date = formatCollectBy(collectBy, lang);
  const url = sellerOrderUrl(order.id);
  const text = collectionOverdueSellerText({
    lang,
    orderRef: order.order_ref,
    collectBy,
    url,
  });

  const { data: customer } = await admin
    .from("customers")
    .select("id, last_customer_message_at")
    .eq("business_id", order.business_id)
    .eq("phone_e164", sellerPhone)
    .maybeSingle();
  const inWindow = isInServiceWindow({
    last_customer_message_at:
      (customer?.last_customer_message_at as string | null) ?? null,
  });

  if (!inWindow) {
    if (!isTemplatesEnabled()) return "unapproved";
    const approved = await lookupApprovedTemplate({
      supabase: admin,
      key: "seller_collection_overdue",
      language: lang,
      businessId: order.business_id,
    });
    if (!approved) return "unapproved";
  }

  try {
    await sendWhatsAppMessage({
      businessId: order.business_id,
      toPhoneE164: sellerPhone,
      text,
      customerId: (customer?.id as string | undefined) ?? undefined,
      supabase: admin,
      audience: "seller",
      templateLanguage: lang,
      template: {
        key: "seller_collection_overdue",
        variables: { ref: order.order_ref, date, url },
      },
    });
    return "sent";
  } catch (err) {
    console.error("[collection-reminders] seller overdue failed", {
      orderId: order.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return "failed";
  }
}
