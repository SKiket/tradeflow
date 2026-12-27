/**
 * Step 34b-2d — buy labels for packed orders at each shop's daily cut-off.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  autoLabelFailureReason,
  autoLabelNotifyAttempts,
  formatAutoLabelFailure,
  autoLabelFailureCode,
  isPermanentAutoLabelFailure,
  MAX_AUTO_LABEL_NOTIFY_ATTEMPTS,
} from "@/lib/orders/auto-label-failure";
import { shouldAutoBuyNow } from "@/lib/orders/auto-label-schedule";
import {
  buyOrderLabels,
  type BuyOrderLabelsDeps,
} from "@/lib/orders/buy-order-labels";
import { parseDispatchSchedule } from "@/lib/orders/delivery-estimate";
import { sellerLabelFailure, type LabelLang } from "@/lib/orders/label-copy";
import { validateSellerParcels } from "@/lib/orders/pack-order";
import { resolvePackLang } from "@/lib/orders/pack-copy";
import { ORDER_STATUS } from "@/lib/orders/status";
import { publicAppOrigin } from "@/lib/storefront/url";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { notifySellerOfAutoLabels } from "@/lib/support/notify-seller";

export type AutoLabelsResult = {
  shopsChecked: number;
  ordersTried: number;
  ordersBought: number;
  parcelsBought: number;
  failures: number;
  skippedByBudget: number;
};

type ShopRow = {
  id: string;
  dispatch_days?: unknown;
  dispatch_cutoff_hour?: unknown;
  dispatch_handling_days?: unknown;
};

type OrderRow = {
  id: string;
  order_ref: string;
  packed_parcels: unknown;
  label_auto_failure: string | null;
  label_auto_notified_at: string | null;
};

function ordersPageUrl(): string {
  return `${publicAppOrigin()}/dashboard/orders?status=to_pack`;
}

function canRetryNotify(order: OrderRow): boolean {
  if (order.label_auto_notified_at) return false;
  if (!autoLabelFailureReason(order.label_auto_failure)) return false;
  return (
    autoLabelNotifyAttempts(order.label_auto_failure) <
    MAX_AUTO_LABEL_NOTIFY_ATTEMPTS
  );
}

export async function runAutoLabels(
  admin: SupabaseClient,
  options: {
    now?: Date;
    timeBudgetMs?: number;
    maxOrders?: number;
    businessIds?: string[];
    deps?: BuyOrderLabelsDeps;
    buyOne?: typeof buyOrderLabels;
  } = {},
): Promise<AutoLabelsResult> {
  const now = options.now ?? new Date();
  const timeBudgetMs = options.timeBudgetMs ?? 45_000;
  const maxOrders = options.maxOrders ?? 100;
  const buyOne = options.buyOne ?? buyOrderLabels;
  const started = Date.now();
  const counts: AutoLabelsResult = {
    shopsChecked: 0,
    ordersTried: 0,
    ordersBought: 0,
    parcelsBought: 0,
    failures: 0,
    skippedByBudget: 0,
  };

  let shopQuery = admin
    .from("businesses")
    .select(
      "id, auto_labels_enabled, dispatch_days, dispatch_cutoff_hour, dispatch_handling_days",
    )
    .eq("auto_labels_enabled", true)
    .is("deleted_at", null);
  if (options.businessIds?.length) {
    shopQuery = shopQuery.in("id", options.businessIds);
  }
  const { data: shops, error: shopError } = await shopQuery;
  if (shopError) {
    if (/auto_labels_enabled|label_auto_failure|labels_claimed_at/i.test(shopError.message)) {
      console.warn("[auto-labels] migration not applied yet", shopError.message);
      return counts;
    }
    throw new Error(`auto-labels shop lookup failed: ${shopError.message}`);
  }

  const dueShops = ((shops ?? []) as ShopRow[]).filter((shop) =>
    shouldAutoBuyNow({
      now,
      schedule: parseDispatchSchedule(shop),
    }),
  );

  let stop = false;
  for (const shop of dueShops) {
    if (stop) {
      const leftover = await listPendingOrders(admin, shop.id);
      counts.skippedByBudget += leftover.length;
      continue;
    }

    counts.shopsChecked += 1;
    const pending = await listPendingOrders(admin, shop.id);
    let boughtOrders = 0;
    let boughtParcels = 0;
    const attention: Array<{ orderRef: string; orderId: string; reason: string }> =
      [];

    for (let index = 0; index < pending.length; index += 1) {
      const order = pending[index]!;
      const storedReason = autoLabelFailureReason(order.label_auto_failure);
      if (isPermanentAutoLabelFailure(storedReason)) {
        if (canRetryNotify(order) && storedReason) {
          attention.push({
            orderRef: order.order_ref,
            orderId: order.id,
            reason: storedReason,
          });
        }
        continue;
      }

      if (
        Date.now() - started >= timeBudgetMs ||
        counts.ordersTried >= maxOrders
      ) {
        counts.skippedByBudget += pending.length - index;
        stop = true;
        break;
      }

      counts.ordersTried += 1;
      try {
        const packed = validateSellerParcels(order.packed_parcels);
        const result = await buyOne({
          supabase: admin,
          orderId: order.id,
          deps: options.deps,
        });
        if (result.ok) {
          boughtOrders += 1;
          boughtParcels += result.shipments.length;
          counts.ordersBought += 1;
          counts.parcelsBought += result.shipments.length;
          continue;
        }
        if (result.reason === "already_in_progress") {
          continue;
        }
        const code = autoLabelFailureCode({
          reason: result.reason,
          bought: result.bought,
          total: result.total || (packed.ok ? packed.parcels.length : 0),
        });
        const previousReason = autoLabelFailureReason(order.label_auto_failure);
        const attempts =
          previousReason === code
            ? autoLabelNotifyAttempts(order.label_auto_failure)
            : 0;
        const { error: failError } = await admin
          .from("orders")
          .update({ label_auto_failure: formatAutoLabelFailure(code, attempts) })
          .eq("id", order.id);
        if (failError) {
          console.warn("[auto-labels] could not store failure", {
            orderId: order.id,
            error: failError.message,
          });
        }
        counts.failures += 1;
        const alreadyTold =
          Boolean(order.label_auto_notified_at) && previousReason === code;
        if (
          !alreadyTold &&
          attempts < MAX_AUTO_LABEL_NOTIFY_ATTEMPTS
        ) {
          attention.push({
            orderRef: order.order_ref,
            orderId: order.id,
            reason: code,
          });
        }
      } catch (err) {
        counts.failures += 1;
        console.error("[auto-labels] order failed", {
          orderId: order.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (boughtOrders > 0 || attention.length > 0) {
      try {
        const rawLang = await getBusinessSellerLanguage(admin, shop.id);
        const lang: LabelLang = resolvePackLang(rawLang);
        const notified = await notifySellerOfAutoLabels({
          businessId: shop.id,
          lang,
          boughtOrders,
          boughtParcels,
          attention,
          dashboardUrl: ordersPageUrl(),
          supabase: admin,
        });
        if (attention.length) {
          if (notified.ok) {
            await admin
              .from("orders")
              .update({ label_auto_notified_at: new Date().toISOString() })
              .in(
                "id",
                attention.map((row) => row.orderId),
              );
          } else {
            await bumpNotifyAttempts(admin, attention.map((row) => row.orderId));
          }
        }
      } catch (err) {
        console.error("[auto-labels] seller notify failed", {
          businessId: shop.id,
          error: err instanceof Error ? err.message : String(err),
        });
        if (attention.length) {
          await bumpNotifyAttempts(admin, attention.map((row) => row.orderId));
        }
      }
    }
  }

  return counts;
}

async function bumpNotifyAttempts(
  admin: SupabaseClient,
  orderIds: string[],
): Promise<void> {
  if (!orderIds.length) return;
  const { data, error } = await admin
    .from("orders")
    .select("id, label_auto_failure")
    .in("id", orderIds);
  if (error) {
    console.warn("[auto-labels] could not read notify attempts", error.message);
    return;
  }
  for (const row of data ?? []) {
    const stored = (row.label_auto_failure as string | null) ?? null;
    const reason = autoLabelFailureReason(stored);
    if (!reason) continue;
    const next = Math.min(
      MAX_AUTO_LABEL_NOTIFY_ATTEMPTS,
      autoLabelNotifyAttempts(stored) + 1,
    );
    const { error: updateError } = await admin
      .from("orders")
      .update({ label_auto_failure: formatAutoLabelFailure(reason, next) })
      .eq("id", row.id as string);
    if (updateError) {
      console.warn("[auto-labels] could not store notify attempts", {
        orderId: row.id,
        error: updateError.message,
      });
    }
  }
}

export async function listPendingOrders(
  admin: SupabaseClient,
  businessId: string,
): Promise<OrderRow[]> {
  const { rows, error } = await fetchAllRows<OrderRow>((from, to) =>
    admin
      .from("orders")
      .select(
        "id, order_ref, packed_at, packed_parcels, label_auto_failure, label_auto_notified_at",
      )
      .eq("business_id", businessId)
      .eq("status", ORDER_STATUS.PAID)
      .eq("delivery_method", "delivery")
      .not("packed_at", "is", null)
      .is("deleted_at", null)
      .order("packed_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (error) {
    throw new Error(`auto-labels order lookup failed: ${error}`);
  }
  return rows.filter((order) => {
    if (!isPermanentAutoLabelFailure(order.label_auto_failure)) return true;
    return canRetryNotify(order);
  });
}

export function autoLabelsAttentionLine(
  orderRef: string,
  reason: string,
  lang: LabelLang,
  dashboardUrl: string,
): string {
  const mappedReason = autoLabelFailureReason(reason) ?? reason;
  const mapped = sellerLabelFailure({
    reason: mappedReason,
    bought: mappedReason === "partial" ? 1 : 0,
    total: mappedReason === "partial" ? 2 : 0,
    lang,
  });
  return `${orderRef}: ${mapped.message} ${dashboardUrl}`;
}
