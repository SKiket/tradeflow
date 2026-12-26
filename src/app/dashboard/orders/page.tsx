import { Suspense } from "react";

import { fetchPaidOrderFacts } from "@/lib/analytics/paid-orders";
import { resolvePerformanceLang } from "@/lib/analytics/performance-copy";
import {
  rollingWindow,
} from "@/lib/analytics/performance-periods";
import { inWindow } from "@/lib/analytics/ranges";
import { totalsFor } from "@/lib/analytics/summarize";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { fetchSellerAttention } from "@/lib/dashboard/seller-attention";
import { resolveAttentionLang } from "@/lib/dashboard/seller-attention-copy";
import { unwrapRelation } from "@/lib/orders/display";
import { resolvePackLang } from "@/lib/orders/pack-copy";
import { listReadyToBuyOrders, listToPackOrders } from "@/lib/orders/pack-order";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

import { PerformanceHomeLink } from "../performance-home-link";
import { ShareHomeLink } from "../share-home-link";
import { SellerAttentionPanel } from "../seller-attention-panel";
import { requireSeller } from "../require-seller";
import { parseOrdersPage, parseOrdersStatus } from "./orders-query";
import { OrdersTable, type OrderListRow } from "./orders-table";

export default async function OrdersPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; page?: string; q?: string }>;
}) {
  const { supabase, businessId, business } = await requireSeller();
  const params = searchParams ? await searchParams : {};
  const initialStatus = parseOrdersStatus(params.status);
  const initialPage = parseOrdersPage(params.page);
  const initialQuery = params.q?.trim() ?? "";

  const ordersSelectWithPacked =
    "id, order_ref, status, total_pence, created_at, delivery_method, packed_at, customers(phone_e164, name)";
  const ordersSelect =
    "id, order_ref, status, total_pence, created_at, delivery_method, customers(phone_e164, name)";

  let ordersResult = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from("orders")
      .select(ordersSelectWithPacked)
      .eq("business_id", businessId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
  );
  if (ordersResult.error && /packed_at/i.test(ordersResult.error)) {
    ordersResult = await fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("orders")
        .select(ordersSelect)
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    );
  }

  const [
    attention,
    sellerLang,
    paidFacts,
    toPackResult,
    readyResult,
    labelRows,
    shopAuto,
  ] = await Promise.all([
      fetchSellerAttention(supabase, {
        id: business.id,
        stripe_connected_account_id:
          (business.stripe_connected_account_id as string | null) ?? null,
        stripe_charges_enabled:
          (business.stripe_charges_enabled as boolean | null) ?? null,
        stripe_transfers_capability_active:
          (business.stripe_transfers_capability_active as boolean | null) ?? null,
      }),
      getBusinessSellerLanguage(supabase, businessId),
      fetchPaidOrderFacts(supabase, businessId),
      listToPackOrders(supabase, businessId),
      listReadyToBuyOrders(supabase, businessId),
      supabase.from("order_shipments").select("id").limit(1),
      supabase
        .from("businesses")
        .select("dispatch_cutoff_hour, auto_labels_enabled")
        .eq("id", businessId)
        .maybeSingle()
        .then(async (result) => {
          if (
            result.error &&
            /auto_labels_enabled|dispatch_cutoff_hour/i.test(result.error.message)
          ) {
            return supabase
              .from("businesses")
              .select("dispatch_cutoff_hour")
              .eq("id", businessId)
              .maybeSingle();
          }
          return result;
        }),
    ]);

  const { rows: data, error } = ordersResult;
  const lang = resolveAttentionLang(sellerLang);
  const packLang = resolvePackLang(sellerLang);
  const toPack = toPackResult.ok ? toPackResult.orders : [];
  const readyToBuy = readyResult.ok ? readyResult.orders : [];
  const hasPrintableLabels = Boolean(labelRows.data?.length);
  const shopAutoRow = (shopAuto.data ?? {}) as {
    dispatch_cutoff_hour?: unknown;
    auto_labels_enabled?: unknown;
  };
  const cutoffHour =
    typeof shopAutoRow.dispatch_cutoff_hour === "number"
      ? shopAutoRow.dispatch_cutoff_hour
      : 15;
  const autoLabelsEnabled = shopAutoRow.auto_labels_enabled !== false;
  const perfLang = resolvePerformanceLang(sellerLang);
  const recentSales = totalsFor(
    paidFacts.facts.filter((row) =>
      inWindow(row.paidAt, rollingWindow(30)),
    ),
  ).revenuePence;

  if (error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Orders</h1>
        <p className="text-sm text-destructive">
          Couldn&apos;t load orders. {error}
        </p>
      </div>
    );
  }

  const orders: OrderListRow[] = data.map((row) => {
    const customer = unwrapRelation(
      row.customers as
        | { phone_e164: string; name: string | null }
        | { phone_e164: string; name: string | null }[]
        | null,
    );
    return {
      id: row.id as string,
      order_ref: row.order_ref as string,
      status: row.status as string,
      total_pence: row.total_pence as number,
      created_at: row.created_at as string,
      customer_phone: customer?.phone_e164 ?? null,
      customer_name: customer?.name ?? null,
      delivery_method: (row.delivery_method as string | null) ?? null,
      packed_at:
        typeof (row as { packed_at?: unknown }).packed_at === "string"
          ? String((row as { packed_at: string }).packed_at)
          : null,
    };
  });

  return (
    <div className="space-y-6">
      <SellerAttentionPanel items={attention} lang={lang} />
      <div>
        <h1 className="tf-page-heading">Orders</h1>
        <p className="text-sm text-muted-foreground">
          {orders.length === 0
            ? "Your orders will appear here."
            : `${orders.length} order${orders.length === 1 ? "" : "s"}, newest first.`}
        </p>
        <PerformanceHomeLink salesPence={recentSales} lang={perfLang} />
        <ShareHomeLink lang={sellerLang} />
      </div>
      <Suspense
        fallback={
          <p className="text-sm text-muted-foreground">Loading orders…</p>
        }
      >
        <OrdersTable
          orders={orders}
          toPack={toPack}
          readyToBuy={readyToBuy}
          hasPrintableLabels={hasPrintableLabels}
          autoLabelsEnabled={autoLabelsEnabled}
          cutoffHour={cutoffHour}
          lang={packLang}
          initialStatus={initialStatus}
          initialPage={initialPage}
          initialQuery={initialQuery}
        />
      </Suspense>
    </div>
  );
}
