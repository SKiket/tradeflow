import type { SupabaseClient } from "@supabase/supabase-js";

import type { AllergensStatus, FaqItem } from "@/lib/knowledge/types";
import { parseSizeClass, type SizeClass } from "@/lib/orders/delivery-rates";
import { DEFAULT_WEIGHT_GRAMS } from "@/lib/shippo/client";

export type NewProductVariant = {
  label: string | null;
  stock_quantity: number;
  low_stock_threshold: number;
  track_inventory: boolean;
  weight_grams: number;
};

export type NewProductInput = {
  businessId: string;
  name: string;
  description: string | null;
  price_pence: number;
  photo_url: string | null;
  active: boolean;
  usage_instructions?: string | null;
  ingredients?: string | null;
  storage_and_care?: string | null;
  size_and_fit?: string | null;
  allergens_text?: string | null;
  allergens_status?: AllergensStatus;
  product_faqs?: FaqItem[];
  size_class?: SizeClass;
  weight_grams?: number | null;
  length_mm?: number | null;
  width_mm?: number | null;
  height_mm?: number | null;
  packing_estimated?: boolean;
  variants: NewProductVariant[];
};

/**
 * Creates one product and its variants. Used by the dashboard form and
 * CSV import so both paths write the same shape of rows.
 *
 * If variant inserts fail after the product row exists, the product (and
 * any variants that did land) are deleted so we do not leave an
 * unorderable product in the catalogue.
 */
export async function createProductWithVariants(
  supabase: SupabaseClient,
  input: NewProductInput,
): Promise<{ productId: string }> {
  if (input.variants.length === 0) {
    throw new Error("A product needs at least one variant.");
  }

  const productWeight =
    typeof input.weight_grams === "number" &&
    Number.isInteger(input.weight_grams) &&
    input.weight_grams >= 1 &&
    input.weight_grams <= 30000
      ? input.weight_grams
      : null;
  const baseInsert = {
    business_id: input.businessId,
    name: input.name,
    description: input.description,
    price_pence: input.price_pence,
    photo_url: input.photo_url,
    active: input.active,
    usage_instructions: input.usage_instructions ?? null,
    ingredients: input.ingredients ?? null,
    storage_and_care: input.storage_and_care ?? null,
    size_and_fit: input.size_and_fit ?? null,
    allergens_text: input.allergens_text ?? null,
    allergens_status: input.allergens_status ?? "not_provided",
    product_faqs: input.product_faqs ?? [],
    size_class: parseSizeClass(input.size_class),
  };
  const measurements = {
    length_mm:
      typeof input.length_mm === "number" && input.length_mm > 0
        ? Math.round(input.length_mm)
        : null,
    width_mm:
      typeof input.width_mm === "number" && input.width_mm > 0
        ? Math.round(input.width_mm)
        : null,
    height_mm:
      typeof input.height_mm === "number" && input.height_mm > 0
        ? Math.round(input.height_mm)
        : null,
    packing_estimated: input.packing_estimated === true,
  };
  let { data: inserted, error: insertError } = await supabase
    .from("products")
    .insert({ ...baseInsert, weight_grams: productWeight, ...measurements })
    .select("id")
    .single();
  if (
    insertError &&
    /length_mm|width_mm|height_mm|packing_estimated/i.test(insertError.message)
  ) {
    const retryMeasurements = await supabase
      .from("products")
      .insert({ ...baseInsert, weight_grams: productWeight })
      .select("id")
      .single();
    inserted = retryMeasurements.data;
    insertError = retryMeasurements.error;
  }
  if (insertError && /weight_grams/i.test(insertError.message)) {
    const retry = await supabase
      .from("products")
      .insert(baseInsert)
      .select("id")
      .single();
    inserted = retry.data;
    insertError = retry.error;
  }

  if (insertError || !inserted) {
    throw new Error(insertError?.message ?? "Product insert failed");
  }
  const productId = inserted.id as string;

  try {
    for (const variant of input.variants) {
      const weight =
        Number.isInteger(variant.weight_grams) && variant.weight_grams > 0
          ? variant.weight_grams
          : DEFAULT_WEIGHT_GRAMS;
      const { error: variantError } = await supabase
        .from("product_variants")
        .insert({
          product_id: productId,
          business_id: input.businessId,
          label: variant.label,
          stock_quantity: Math.max(0, variant.stock_quantity),
          reserved_quantity: 0,
          low_stock_threshold: Math.max(0, variant.low_stock_threshold),
          track_inventory: variant.track_inventory,
          weight_grams: weight,
        });
      if (variantError) throw new Error(variantError.message);
    }
  } catch (caught) {
    await supabase.from("product_images").delete().eq("product_id", productId);
    await supabase.from("product_variants").delete().eq("product_id", productId);
    await supabase.from("products").delete().eq("id", productId);
    throw caught;
  }

  return { productId };
}

/**
 * Creates many products. If any insert fails, previously created products
 * in this batch are deleted so the import stays all-or-nothing.
 */
export async function createCatalogProducts(
  supabase: SupabaseClient,
  products: NewProductInput[],
): Promise<{ productIds: string[] }> {
  const productIds: string[] = [];
  try {
    for (const product of products) {
      const created = await createProductWithVariants(supabase, product);
      productIds.push(created.productId);
    }
    return { productIds };
  } catch (caught) {
    for (const id of productIds.reverse()) {
      await supabase.from("product_images").delete().eq("product_id", id);
      await supabase.from("product_variants").delete().eq("product_id", id);
      await supabase.from("products").delete().eq("id", id);
    }
    throw caught;
  }
}
