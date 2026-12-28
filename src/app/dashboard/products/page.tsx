import Link from "next/link";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { isVariantLowStock } from "@/lib/products/stock";
import { productFitsDelivery } from "@/lib/shipping/size-from-measurements";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

import { requireSeller } from "../require-seller";
import { ProductsList, type ProductListRow } from "./products-list";

type VariantStockRow = {
  id: string;
  deleted_at: string | null;
  track_inventory: boolean | null;
  stock_quantity: number | null;
  reserved_quantity: number | null;
  low_stock_threshold: number | null;
};

export default async function ProductsPage() {
  const { supabase, businessId } = await requireSeller();
  const sellerLang = await getBusinessSellerLanguage(supabase, businessId);
  const listSelect =
    "id, name, price_pence, active, updated_at, photo_url, weight_grams, length_mm, width_mm, height_mm, product_images(image_url, sort_order), product_variants(id, deleted_at, track_inventory, stock_quantity, reserved_quantity, low_stock_threshold)";
  const listSelectWeight =
    "id, name, price_pence, active, updated_at, photo_url, weight_grams, product_images(image_url, sort_order), product_variants(id, deleted_at, track_inventory, stock_quantity, reserved_quantity, low_stock_threshold)";
  const listSelectNoWeight =
    "id, name, price_pence, active, updated_at, photo_url, product_images(image_url, sort_order), product_variants(id, deleted_at, track_inventory, stock_quantity, reserved_quantity, low_stock_threshold)";
  let { rows: data, error } = await fetchAllRows<Record<string, unknown>>(
    (from, to) =>
      supabase
        .from("products")
        .select(listSelect)
        .eq("business_id", businessId)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
  );
  if (error) {
    const retryWeight = await fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("products")
        .select(listSelectWeight)
        .eq("business_id", businessId)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    );
    data = retryWeight.rows;
    error = retryWeight.error;
  }
  if (error) {
    const retry = await fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("products")
        .select(listSelectNoWeight)
        .eq("business_id", businessId)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    );
    data = retry.rows;
    error = retry.error;
  }

  if (error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Products</h1>
        <p className="text-sm text-destructive">
          Couldn&apos;t load products. {error}
        </p>
      </div>
    );
  }

  const products: ProductListRow[] = data.map((row) => {
    const variants = (
      Array.isArray(row.product_variants) ? row.product_variants : []
    ) as VariantStockRow[];
    const live = variants.filter((variant) => !variant.deleted_at);
    const images = (
      Array.isArray(row.product_images) ? row.product_images : []
    ) as { image_url: string; sort_order: number }[];
    const firstImage = images
      .slice()
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((image) => image.image_url?.trim())
      .find(Boolean);
    const photoUrl =
      firstImage ||
      ((row.photo_url as string | null)?.trim() || null);
    return {
      id: row.id as string,
      name: row.name as string,
      price_pence: row.price_pence as number,
      active: row.active as boolean,
      variant_count: live.length,
      low_stock: live.some((variant) => isVariantLowStock(variant)),
      updated_at: row.updated_at as string,
      photoUrl,
      missing_weight:
        "weight_grams" in row ? row.weight_grams == null : false,
      no_delivery_fit: !productFitsDelivery({
        lengthMm: typeof row.length_mm === "number" ? row.length_mm : null,
        widthMm: typeof row.width_mm === "number" ? row.width_mm : null,
        heightMm: typeof row.height_mm === "number" ? row.height_mm : null,
        weightGrams:
          typeof row.weight_grams === "number" ? row.weight_grams : null,
      }),
    };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="tf-page-heading">Products</h1>
          <p className="text-sm text-muted-foreground">
            {products.length === 0
              ? "Your catalogue will appear here."
              : `${products.length} product${products.length === 1 ? "" : "s"}.`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/dashboard/products/import"
            className="inline-flex h-8 items-center rounded-lg border px-3 text-sm font-medium hover:bg-muted"
          >
            Import CSV
          </Link>
          <a
            href="/api/dashboard/products/export"
            className="inline-flex h-8 items-center rounded-lg border px-3 text-sm font-medium hover:bg-muted"
          >
            Export products (CSV)
          </a>
          <Link
            href="/dashboard/products/new"
            className="inline-flex h-8 items-center rounded-lg bg-tradeflow-cta px-3 text-sm font-medium text-tradeflow-cta-text hover:bg-tradeflow-cta-hover"
          >
            Add product
          </Link>
        </div>
      </div>
      <ProductsList products={products} lang={sellerLang ?? "en"} />
    </div>
  );
}
