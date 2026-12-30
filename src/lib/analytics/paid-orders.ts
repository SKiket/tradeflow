import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * One row per order, keyed off the first transition INTO PAID in
 * order_status_history. Revenue is net of refunded_amount_pence.
 *
 * This is the dashboard source of truth. analytics_cache is a leftover
 * 3-day rolling snapshot and is not read for display.
 */
export type PaidOrderFact = {
  orderId: string;
  customerId: string | null;
  paidAt: string;
  totalPence: number;
  refundedPence: number;
  netPence: number;
  /** Current order status (for status / returns breakdown). */
  status: string;
  /** Order channel: whatsapp | storefront | other. */
  channel: string;
};

export async function fetchPaidOrderFacts(
  supabase: SupabaseClient,
  businessId: string,
): Promise<{ facts: PaidOrderFact[]; error: string | null }> {
  // Paginate past the default 1000-row PostgREST cap.
  const PAGE = 1000;
  const history: { order_id: string; changed_at: string }[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error: histError } = await supabase
      .from("order_status_history")
      .select("order_id, changed_at")
      .eq("business_id", businessId)
      .eq("to_status", "PAID")
      .order("changed_at", { ascending: true })
      .order("order_id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (histError) {
      return { facts: [], error: histError.message };
    }
    const page = data ?? [];
    for (const row of page) {
      history.push({
        order_id: row.order_id as string,
        changed_at: row.changed_at as string,
      });
    }
    if (page.length < PAGE) break;
  }

  const firstPaid = new Map<string, string>();
  for (const row of history) {
    const orderId = row.order_id;
    if (firstPaid.has(orderId)) continue;
    firstPaid.set(orderId, row.changed_at);
  }

  if (firstPaid.size === 0) return { facts: [], error: null };

  // One paginated scan of the shop's orders (avoids huge .in() URL lists).
  const orderById = new Map<
    string,
    {
      id: string;
      customer_id: string | null;
      total_pence: number | null;
      refunded_amount_pence: number | null;
      status: string | null;
      channel: string | null;
    }
  >();
  for (let from = 0; ; from += PAGE) {
    const { data, error: orderError } = await supabase
      .from("orders")
      .select(
        "id, customer_id, total_pence, refunded_amount_pence, status, channel",
      )
      .eq("business_id", businessId)
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (orderError) {
      return { facts: [], error: orderError.message };
    }
    const page = data ?? [];
    for (const row of page) {
      orderById.set(row.id as string, row as {
        id: string;
        customer_id: string | null;
        total_pence: number | null;
        refunded_amount_pence: number | null;
        status: string | null;
        channel: string | null;
      });
    }
    if (page.length < PAGE) break;
  }

  const facts: PaidOrderFact[] = [];
  for (const [orderId, paidAt] of firstPaid) {
    const order = orderById.get(orderId);
    if (!order) continue;
    const totalPence = (order.total_pence as number) ?? 0;
    const refundedPence = (order.refunded_amount_pence as number) ?? 0;
    const channelRaw = String(order.channel ?? "")
      .trim()
      .toLowerCase();
    const channel =
      channelRaw === "whatsapp" || channelRaw === "storefront"
        ? channelRaw
        : "other";
    facts.push({
      orderId,
      customerId: (order.customer_id as string | null) ?? null,
      paidAt,
      totalPence,
      refundedPence,
      netPence: Math.max(0, totalPence - refundedPence),
      status: String(order.status ?? ""),
      channel,
    });
  }

  facts.sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.orderId.localeCompare(b.orderId));
  return { facts, error: null };
}

export type LineItemRow = {
  orderId: string;
  quantity: number;
  unitPricePence: number;
  productId: string | null;
  productName: string;
  /** Per-unit cost at sale time. NULL means unknown — never treat as zero. */
  costPenceSnapshot: number | null;
};

export async function fetchPaidOrderItems(
  supabase: SupabaseClient,
  businessId: string,
  orderIds: string[],
): Promise<{ items: LineItemRow[]; error: string | null }> {
  if (orderIds.length === 0) return { items: [], error: null };

  const wanted = new Set(orderIds);
  // Paginate the shop's line items once, then keep rows for the requested orders.
  // Avoids hundreds of .in() round-trips on large period sets.
  const PAGE = 1000;
  const rows: {
    order_id: string;
    quantity: number;
    unit_price_pence: number;
    product_variant_id: string | null;
    cost_pence_snapshot: number | null;
  }[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("order_items")
      .select(
        "order_id, quantity, unit_price_pence, product_variant_id, cost_pence_snapshot",
      )
      .eq("business_id", businessId)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return { items: [], error: error.message };
    const page = data ?? [];
    for (const row of page) {
      if (wanted.has(row.order_id as string)) {
        rows.push({
          order_id: row.order_id as string,
          quantity: (row.quantity as number) ?? 0,
          unit_price_pence: (row.unit_price_pence as number) ?? 0,
          product_variant_id: (row.product_variant_id as string | null) ?? null,
          cost_pence_snapshot:
            typeof row.cost_pence_snapshot === "number"
              ? row.cost_pence_snapshot
              : null,
        });
      }
    }
    if (page.length < PAGE) break;
  }

  // Seller RLS hides soft-deleted products/variants. Resolve names with the
  // admin client so Top products still shows historical items.
  const variantIds = [
    ...new Set(
      rows
        .map((row) => row.product_variant_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const nameByVariantId = new Map<
    string,
    { productId: string | null; productName: string }
  >();
  if (variantIds.length > 0) {
    const admin = createAdminClient();
    for (let i = 0; i < variantIds.length; i += PAGE) {
      const slice = variantIds.slice(i, i + PAGE);
      const { data: variants, error: variantError } = await admin
        .from("product_variants")
        .select("id, product_id, label, products(id, name)")
        .in("id", slice);
      if (variantError) return { items: [], error: variantError.message };
      for (const variant of variants ?? []) {
        const productRaw = variant.products as
          | { id: string; name: string }
          | { id: string; name: string }[]
          | null;
        const product = Array.isArray(productRaw)
          ? (productRaw[0] ?? null)
          : productRaw;
        const productName =
          product?.name?.trim() ||
          (typeof variant.label === "string" && variant.label.trim()
            ? variant.label.trim()
            : "Unknown product");
        nameByVariantId.set(variant.id as string, {
          productId:
            product?.id ??
            ((variant.product_id as string | null) ?? null),
          productName,
        });
      }
    }
  }

  const items: LineItemRow[] = rows.map((row) => {
    const resolved = row.product_variant_id
      ? nameByVariantId.get(row.product_variant_id)
      : undefined;
    return {
      orderId: row.order_id,
      quantity: row.quantity,
      unitPricePence: row.unit_price_pence,
      productId: resolved?.productId ?? null,
      productName: resolved?.productName ?? "Unknown product",
      costPenceSnapshot: row.cost_pence_snapshot,
    };
  });
  return { items, error: null };
}
