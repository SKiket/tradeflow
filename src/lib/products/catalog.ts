import type { SupabaseClient } from "@supabase/supabase-js";

import { parseAllergensStatus, parseFaqArray } from "@/lib/knowledge/validate";
import type { AllergensStatus, FaqItem } from "@/lib/knowledge/types";
import { availableQuantity } from "@/lib/products/stock";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export interface CatalogVariant {
  id: string;
  label: string;
  stock_quantity: number;
  reserved_quantity: number;
  track_inventory: boolean;
  /** Sellable units when inventory is tracked; null when it is not. */
  available: number | null;
}

export interface CatalogProduct {
  id: string;
  name: string;
  description: string | null;
  price_pence: number;
  usage_instructions: string | null;
  ingredients: string | null;
  storage_and_care: string | null;
  size_and_fit: string | null;
  allergens_text: string | null;
  allergens_status: AllergensStatus;
  product_faqs: FaqItem[];
  variants: CatalogVariant[];
}

/**
 * Active catalogue for a business: live products and non-deleted variants.
 * Shared by order_parse (matching) and support_reply (Q&A).
 */
export async function fetchActiveCatalog(
  supabase: SupabaseClient,
  businessId: string,
): Promise<CatalogProduct[]> {
  const { rows: products, error } = await fetchAllRows((from, to) =>
    supabase
      .from("products")
      .select(
        "id, name, description, price_pence, usage_instructions, ingredients, storage_and_care, size_and_fit, allergens_text, allergens_status, product_faqs, product_variants(id, label, stock_quantity, reserved_quantity, track_inventory, deleted_at)",
      )
      .eq("business_id", businessId)
      .eq("active", true)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );

  if (error) {
    throw new Error(`catalog lookup failed: ${error}`);
  }

  return products.map((product) => {
    const variants = (
      (product.product_variants as Array<{
        id: string;
        label: string;
        stock_quantity: number;
        reserved_quantity: number;
        track_inventory: boolean;
        deleted_at: string | null;
      }> | null) ?? []
    )
      .filter((variant) => !variant.deleted_at)
      .map((variant) => {
        const tracked = Boolean(variant.track_inventory);
        return {
          id: variant.id,
          label: variant.label,
          stock_quantity: variant.stock_quantity,
          reserved_quantity: variant.reserved_quantity ?? 0,
          track_inventory: tracked,
          available: tracked
            ? availableQuantity(
                variant.stock_quantity,
                variant.reserved_quantity,
              )
            : null,
        };
      });

    const faqs = parseFaqArray(product.product_faqs, 10).items;

    return {
      id: product.id as string,
      name: product.name as string,
      description: (product.description as string | null) ?? null,
      price_pence: product.price_pence as number,
      usage_instructions: (product.usage_instructions as string | null) ?? null,
      ingredients: (product.ingredients as string | null) ?? null,
      storage_and_care: (product.storage_and_care as string | null) ?? null,
      size_and_fit: (product.size_and_fit as string | null) ?? null,
      allergens_text: (product.allergens_text as string | null) ?? null,
      allergens_status: parseAllergensStatus(product.allergens_status),
      product_faqs: faqs,
      variants,
    };
  });
}

/** Names of existing products, used to catch duplicates on CSV import. */
export async function fetchExistingProductNames(
  supabase: SupabaseClient,
  businessId: string,
): Promise<{ names: string[]; error: string | null }> {
  const { rows, error } = await fetchAllRows((from, to) =>
    supabase
      .from("products")
      .select("name")
      .eq("business_id", businessId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );
  return { names: rows.map((row) => row.name as string), error };
}
