import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAllRows } from "@/lib/supabase/fetch-all";

import {
  buildStockReport,
  SOLD_LOOKBACK_DAYS,
  soldUnitsFromSaleChange,
  type StockReport,
  type StockVariantInput,
} from "./stock-report";

type VariantJoin = {
  id: string;
  name: string;
  deleted_at: string | null;
};

export async function loadStockReport(
  supabase: SupabaseClient,
  businessId: string,
): Promise<{ report: StockReport | null; error: string | null }> {
  const since = new Date(
    Date.now() - SOLD_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const [variants, movements, receipts] = await Promise.all([
    fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("product_variants")
        .select(
          "id, label, stock_quantity, reserved_quantity, low_stock_threshold, track_inventory, deleted_at, avg_cost_pence, product_id, products!inner(id, name, deleted_at)",
        )
        .eq("business_id", businessId)
        .eq("track_inventory", true)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{ variant_id: string; change: number }>((from, to) =>
      supabase
        .from("inventory_movements")
        .select("variant_id, change")
        .eq("business_id", businessId)
        .eq("reason", "sale")
        .lt("change", 0)
        .gte("created_at", since)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{
      variant_id: string;
      supplier: string | null;
      unit_cost_pence: number;
      created_at: string;
    }>((from, to) =>
      supabase
        .from("stock_receipts")
        .select("variant_id, supplier, unit_cost_pence, created_at")
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    ),
  ]);

  if (variants.error) return { report: null, error: variants.error };
  if (movements.error) return { report: null, error: movements.error };
  if (receipts.error) return { report: null, error: receipts.error };

  const soldByVariant = new Map<string, number>();
  for (const row of movements.rows) {
    const sold = soldUnitsFromSaleChange(row.change);
    if (sold <= 0) continue;
    soldByVariant.set(
      row.variant_id,
      (soldByVariant.get(row.variant_id) ?? 0) + sold,
    );
  }

  const latestReceipt = new Map<
    string,
    { supplier: string | null; unitCostPence: number }
  >();
  for (const row of receipts.rows) {
    if (latestReceipt.has(row.variant_id)) continue;
    latestReceipt.set(row.variant_id, {
      supplier: row.supplier,
      unitCostPence: row.unit_cost_pence,
    });
  }

  const inputs: StockVariantInput[] = [];
  for (const row of variants.rows) {
    const productRaw = row.products as VariantJoin | VariantJoin[] | null;
    const product = Array.isArray(productRaw) ? productRaw[0] : productRaw;
    if (!product || product.deleted_at) continue;
    const receipt = latestReceipt.get(row.id as string);
    inputs.push({
      variantId: row.id as string,
      productId: product.id,
      productName: product.name,
      variantLabel: (row.label as string | null) ?? null,
      stockQuantity: Number(row.stock_quantity ?? 0),
      reservedQuantity: Number(row.reserved_quantity ?? 0),
      lowStockThreshold: Number(row.low_stock_threshold ?? 0),
      trackInventory: row.track_inventory === true,
      avgCostPence:
        typeof row.avg_cost_pence === "number" ? row.avg_cost_pence : null,
      sold30d: soldByVariant.get(row.id as string) ?? 0,
      lastSupplier: receipt?.supplier ?? null,
      lastUnitCostPence: receipt?.unitCostPence ?? null,
    });
  }

  return { report: buildStockReport(inputs), error: null };
}
