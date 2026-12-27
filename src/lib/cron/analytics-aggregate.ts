import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAllRows } from "@/lib/supabase/fetch-all";

/** Trailing UTC days the hourly job rewrites (today + previous 2) so late
 *  refund.updated webhooks correct recent days.
 *
 *  The seller dashboard no longer reads analytics_cache — it computes live
 *  from order_status_history PAID transitions. This job is leftover and
 *  incomplete (it never backfills to a shop's first paid order). */
export const ANALYTICS_RECOMPUTE_DAYS = 3;
export const ANALYTICS_DASHBOARD_DAYS = 14;

export interface AnalyticsRunResult {
  businesses: number;
  days: number;
  rowsUpserted: number;
}

function utcPeriodKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function utcDayStart(daysAgo: number, from = new Date()): Date {
  return new Date(
    Date.UTC(
      from.getUTCFullYear(),
      from.getUTCMonth(),
      from.getUTCDate() - daysAgo,
    ),
  );
}

/**
 * Recompute analytics_cache for each business over the last N UTC days
 * (today + previous 2 by default) so late refund.updated webhooks correct
 * yesterday/the-day-before. Revenue is net of refunded_amount_pence.
 *
 * order_count keys off the transition INTO PAID in order_status_history,
 * not orders.created_at or current status (a later refund must not drop
 * the order from that day's count).
 */
const IN_CHUNK = 200;

export async function runAnalyticsAggregate(
  supabase: SupabaseClient,
  days = ANALYTICS_RECOMPUTE_DAYS,
  businessId?: string,
): Promise<AnalyticsRunResult> {
  const { rows: businesses, error: bizError } = await fetchAllRows<{ id: string }>(
    (from, to) => {
      let query = supabase
        .from("businesses")
        .select("id")
        .is("deleted_at", null)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
      if (businessId) query = query.eq("id", businessId);
      return query;
    },
  );
  if (bizError) {
    throw new Error(`analytics business lookup failed: ${bizError}`);
  }

  const windowStart = utcDayStart(days - 1);
  const windowEnd = utcDayStart(-1); // tomorrow 00:00 UTC
  const periods = Array.from({ length: days }, (_, i) =>
    utcPeriodKey(utcDayStart(i)),
  );

  const { rows: history, error: histError } = await fetchAllRows<{
    order_id: string;
    business_id: string;
    changed_at: string;
  }>((from, to) => {
    let query = supabase
      .from("order_status_history")
      .select("order_id, business_id, changed_at")
      .eq("to_status", "PAID")
      .gte("changed_at", windowStart.toISOString())
      .lt("changed_at", windowEnd.toISOString())
      .order("changed_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (businessId) query = query.eq("business_id", businessId);
    return query;
  });
  if (histError) {
    throw new Error(`analytics PAID-history lookup failed: ${histError}`);
  }

  const firstPaid = new Map<
    string,
    { businessId: string; period: string }
  >();
  for (const row of history) {
    const orderId = row.order_id;
    if (firstPaid.has(orderId)) continue;
    firstPaid.set(orderId, {
      businessId: row.business_id,
      period: utcPeriodKey(new Date(row.changed_at)),
    });
  }

  const orderIds = [...firstPaid.keys()];
  const amounts = new Map<string, { total: number; refunded: number }>();
  if (orderIds.length) {
    for (let i = 0; i < orderIds.length; i += IN_CHUNK) {
      const slice = orderIds.slice(i, i + IN_CHUNK);
      const { data: orders, error: orderError } = await supabase
        .from("orders")
        .select("id, total_pence, refunded_amount_pence")
        .in("id", slice)
        .is("deleted_at", null)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (orderError) {
        throw new Error(`analytics order lookup failed: ${orderError.message}`);
      }
      for (const order of orders ?? []) {
        amounts.set(order.id as string, {
          total: (order.total_pence as number) ?? 0,
          refunded: (order.refunded_amount_pence as number) ?? 0,
        });
      }
    }
  }

  const buckets = new Map<string, { orderCount: number; revenuePence: number }>();
  for (const [orderId, meta] of firstPaid) {
    const amount = amounts.get(orderId);
    if (!amount) continue;
    const key = `${meta.businessId}|${meta.period}`;
    const current = buckets.get(key) ?? { orderCount: 0, revenuePence: 0 };
    current.orderCount += 1;
    current.revenuePence += Math.max(0, amount.total - amount.refunded);
    buckets.set(key, current);
  }

  const now = new Date().toISOString();
  const rows: Array<{
    business_id: string;
    period: string;
    order_count: number;
    revenue_pence: number;
    computed_at: string;
    deleted_at: null;
  }> = [];

  for (const business of businesses) {
    const shopId = business.id;
    for (const period of periods) {
      const bucket = buckets.get(`${shopId}|${period}`) ?? {
        orderCount: 0,
        revenuePence: 0,
      };
      rows.push({
        business_id: shopId,
        period,
        order_count: bucket.orderCount,
        revenue_pence: bucket.revenuePence,
        computed_at: now,
        deleted_at: null,
      });
    }
  }

  if (rows.length) {
    const { error: upsertError } = await supabase.from("analytics_cache").upsert(
      rows,
      { onConflict: "business_id,period" },
    );
    if (upsertError) {
      throw new Error(`analytics_cache upsert failed: ${upsertError.message}`);
    }
  }

  console.info("[analytics] aggregate complete", {
    businesses: businesses.length,
    days,
    rows: rows.length,
  });

  return {
    businesses: businesses.length,
    days,
    rowsUpserted: rows.length,
  };
}
