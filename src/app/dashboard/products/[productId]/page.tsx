import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import {
  fetchVariantInventoryMovements,
  type InventoryMovementRow,
} from "@/lib/inventory/movements";
import { resolveInventoryLang } from "@/lib/inventory/movements-copy";

import { parseSizeClass } from "@/lib/orders/delivery-rates";

import { requireSeller } from "../../require-seller";
import { ProductForm, type ProductFormValues } from "../product-form";
import { StockHistorySection } from "../stock-history";

interface EditProductPageProps {
  params: Promise<{ productId: string }>;
}

export default async function EditProductPage({ params }: EditProductPageProps) {
  const { productId } = await params;
  const { supabase, businessId } = await requireSeller();

  const productSelectWithMeasurements =
    "id, name, description, price_pence, photo_url, active, size_class, weight_grams, length_mm, width_mm, height_mm, packing_estimated, usage_instructions, ingredients, storage_and_care, size_and_fit, allergens_text, allergens_status, product_faqs, product_images(id, image_url, sort_order), product_variants(id, label, stock_quantity, low_stock_threshold, track_inventory, weight_grams, avg_cost_pence)";
  const productSelectWithWeight =
    "id, name, description, price_pence, photo_url, active, size_class, weight_grams, usage_instructions, ingredients, storage_and_care, size_and_fit, allergens_text, allergens_status, product_faqs, product_images(id, image_url, sort_order), product_variants(id, label, stock_quantity, low_stock_threshold, track_inventory, weight_grams, avg_cost_pence)";
  const productSelectNoWeight =
    "id, name, description, price_pence, photo_url, active, size_class, usage_instructions, ingredients, storage_and_care, size_and_fit, allergens_text, allergens_status, product_faqs, product_images(id, image_url, sort_order), product_variants(id, label, stock_quantity, low_stock_threshold, track_inventory, weight_grams, avg_cost_pence)";

  const [{ data: productWithMeasurements, error: productError }, sellerLang] =
    await Promise.all([
      supabase
        .from("products")
        .select(productSelectWithMeasurements)
        .eq("id", productId)
        .eq("business_id", businessId)
        .maybeSingle(),
      getBusinessSellerLanguage(supabase, businessId),
    ]);

  let product = productWithMeasurements;
  if (productError) {
    const retryWeight = await supabase
      .from("products")
      .select(productSelectWithWeight)
      .eq("id", productId)
      .eq("business_id", businessId)
      .maybeSingle();
    product = retryWeight.data as typeof product;
    if (retryWeight.error) {
      const retry = await supabase
        .from("products")
        .select(productSelectNoWeight)
        .eq("id", productId)
        .eq("business_id", businessId)
        .maybeSingle();
      product = retry.data as typeof product;
    }
  }

  if (!product) notFound();

  const variants = Array.isArray(product.product_variants)
    ? product.product_variants
    : product.product_variants
    ? [product.product_variants]
    : [];
  const liveVariants = variants.filter((v) => Boolean(v.id));
  const historyEntries = await Promise.all(
    liveVariants.map(async (variant) => {
      const { rows } = await fetchVariantInventoryMovements(
        supabase,
        businessId,
        variant.id as string,
      );
      return [variant.id as string, rows] as const;
    }),
  );
  const initialByVariant: Record<string, InventoryMovementRow[]> =
    Object.fromEntries(historyEntries);
  const invLang = resolveInventoryLang(sellerLang);

  const images = Array.isArray(product.product_images)
    ? product.product_images
    : product.product_images
      ? [product.product_images]
      : [];

  const faqsRaw = Array.isArray(product.product_faqs)
    ? product.product_faqs
    : [];
  const values: ProductFormValues = {
    id: product.id as string,
    name: product.name as string,
    description: (product.description as string | null) ?? null,
    price_pence: product.price_pence as number,
    size_class: parseSizeClass(
      (product as { size_class?: string | null }).size_class,
    ),
    weight_grams:
      typeof (product as { weight_grams?: number | null }).weight_grams ===
      "number"
        ? (product as { weight_grams: number }).weight_grams
        : null,
    length_mm:
      typeof (product as { length_mm?: number | null }).length_mm === "number"
        ? (product as { length_mm: number }).length_mm
        : null,
    width_mm:
      typeof (product as { width_mm?: number | null }).width_mm === "number"
        ? (product as { width_mm: number }).width_mm
        : null,
    height_mm:
      typeof (product as { height_mm?: number | null }).height_mm === "number"
        ? (product as { height_mm: number }).height_mm
        : null,
    packing_estimated:
      (product as { packing_estimated?: boolean | null }).packing_estimated ===
      true,
    photo_url: (product.photo_url as string | null) ?? null,
    images: images.map((image) => ({
      id: image.id as string,
      image_url: image.image_url as string,
      sort_order: image.sort_order as number,
    })),
    active: product.active as boolean,
    usage_instructions: (product.usage_instructions as string | null) ?? null,
    ingredients: (product.ingredients as string | null) ?? null,
    storage_and_care: (product.storage_and_care as string | null) ?? null,
    size_and_fit: (product.size_and_fit as string | null) ?? null,
    allergens_text: (product.allergens_text as string | null) ?? null,
    allergens_status:
      (product.allergens_status as ProductFormValues["allergens_status"]) ??
      "not_provided",
    product_faqs: faqsRaw
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const rec = item as Record<string, unknown>;
        const question =
          typeof rec.question === "string" ? rec.question : "";
        const answer = typeof rec.answer === "string" ? rec.answer : "";
        if (!question || !answer) return null;
        return { question, answer };
      })
      .filter((item): item is { question: string; answer: string } =>
        Boolean(item),
      ),
    variants: variants.map((variant) => ({
      id: variant.id as string,
      label: (variant.label as string | null) ?? null,
      stock_quantity: variant.stock_quantity as number,
      low_stock_threshold: variant.low_stock_threshold as number,
      track_inventory: variant.track_inventory as boolean,
      weight_grams: (variant.weight_grams as number | null) ?? 200,
      avg_cost_pence:
        typeof (variant as { avg_cost_pence?: number | null }).avg_cost_pence ===
        "number"
          ? (variant as { avg_cost_pence: number }).avg_cost_pence
          : null,
    })),
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          href="/dashboard/products"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Back to products
        </Link>
        <h1 className="tf-page-heading mt-3">
          Edit product
        </h1>
      </div>
      <ProductForm
        businessId={businessId}
        product={values}
        lang={sellerLang ?? "en"}
      />
      <StockHistorySection
        businessId={businessId}
        productId={productId}
        variants={liveVariants.map((variant) => ({
          id: variant.id as string,
          label: (variant.label as string | null) ?? null,
        }))}
        initialByVariant={initialByVariant}
        lang={invLang}
      />
    </div>
  );
}
