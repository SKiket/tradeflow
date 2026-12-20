"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ProductGalleryUpload,
  type GalleryDraft,
} from "@/components/upload/product-gallery-upload";
import { poundsToPence, penceToPoundsInput } from "@/lib/orders/display";
import {
  SIZE_CLASSES,
  SIZE_CLASS_HINTS,
  SIZE_CLASS_LABELS,
  parseSizeClass,
  type SizeClass,
} from "@/lib/orders/delivery-rates";
import {
  blankKnowledgeDraft,
  ProductKnowledgeFields,
  type ProductKnowledgeDraft,
} from "@/components/products/product-knowledge-fields";
import { normaliseProductKnowledge } from "@/lib/knowledge/validate";
import type { AllergensStatus, FaqItem } from "@/lib/knowledge/types";
import { createProductWithVariants } from "@/lib/products/create";
import {
  coverImageUrl,
  replaceProductGallery,
  sortProductImages,
  type ProductImageRow,
} from "@/lib/products/images";
import { createClient } from "@/lib/supabase/client";

export type ProductFormVariant = {
  id?: string;
  label: string | null;
  stock_quantity: number;
  low_stock_threshold: number;
  track_inventory: boolean;
  weight_grams: number;
};

export type ProductFormValues = {
  id?: string;
  name: string;
  description: string | null;
  price_pence: number;
  photo_url: string | null;
  images: ProductImageRow[];
  active: boolean;
  size_class?: SizeClass;
  weight_grams?: number | null;
  usage_instructions?: string | null;
  ingredients?: string | null;
  storage_and_care?: string | null;
  size_and_fit?: string | null;
  allergens_text?: string | null;
  allergens_status?: AllergensStatus;
  product_faqs?: FaqItem[];
  variants: ProductFormVariant[];
};

type VariantDraft = {
  clientId: string;
  id?: string;
  label: string;
  stockQuantity: string;
  /** Stock loaded from DB (edit); used to detect manual adjustments. */
  initialStockQuantity?: number;
  lowStockThreshold: string;
  trackInventory: boolean;
  weightGrams: string;
  removed: boolean;
};

let draftSeq = 0;

function newClientId() {
  draftSeq += 1;
  return `draft-${draftSeq}`;
}

function blankVariant(lowStockThreshold = 5): VariantDraft {
  return {
    clientId: newClientId(),
    label: "",
    stockQuantity: "0",
    lowStockThreshold: String(lowStockThreshold),
    trackInventory: true,
    weightGrams: "200",
    removed: false,
  };
}

function parseIntField(value: string, fallback: number) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

export function ProductForm({
  businessId,
  product,
  defaultLowStockThreshold = 5,
}: {
  businessId: string;
  product?: ProductFormValues;
  defaultLowStockThreshold?: number;
}) {
  const router = useRouter();
  const isEdit = Boolean(product?.id);
  const [name, setName] = useState(product?.name ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [knowledge, setKnowledge] = useState<ProductKnowledgeDraft>(() => {
    if (!product) return blankKnowledgeDraft();
    return {
      usageInstructions: product.usage_instructions ?? "",
      ingredients: product.ingredients ?? "",
      storageAndCare: product.storage_and_care ?? "",
      sizeAndFit: product.size_and_fit ?? "",
      allergensStatus: product.allergens_status ?? "not_provided",
      allergensText: product.allergens_text ?? "",
      faqs: product.product_faqs ?? [],
    };
  });
  const [suggestPending, setSuggestPending] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [price, setPrice] = useState(
    product ? penceToPoundsInput(product.price_pence) : "",
  );
  const [sizeClass, setSizeClass] = useState<SizeClass>(
    parseSizeClass(product?.size_class),
  );
  const [productWeightGrams, setProductWeightGrams] = useState(
    product?.weight_grams != null ? String(product.weight_grams) : "",
  );
  const [images, setImages] = useState<GalleryDraft[]>(() => {
    if (product?.images?.length) {
      return sortProductImages(product.images).map((image) => ({
        clientId: image.id,
        url: image.image_url,
      }));
    }
    if (product?.photo_url) {
      return [{ clientId: "cover-fallback", url: product.photo_url }];
    }
    return [];
  });
  const [photoUploading, setPhotoUploading] = useState(false);
  const [active, setActive] = useState(product?.active ?? true);
  const [variants, setVariants] = useState<VariantDraft[]>(() => {
    if (product?.variants.length) {
      return product.variants.map((variant) => ({
        clientId: variant.id ?? newClientId(),
        id: variant.id,
        label: variant.label ?? "",
        stockQuantity: String(variant.stock_quantity),
        initialStockQuantity: variant.stock_quantity,
        lowStockThreshold: String(variant.low_stock_threshold),
        trackInventory: variant.track_inventory,
        weightGrams: String(variant.weight_grams ?? 200),
        removed: false,
      }));
    }
    return isEdit ? [] : [blankVariant(defaultLowStockThreshold)];
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleVariants = variants.filter((variant) => !variant.removed);

  function updateVariant(clientId: string, patch: Partial<VariantDraft>) {
    setVariants((current) =>
      current.map((variant) =>
        variant.clientId === clientId ? { ...variant, ...patch } : variant,
      ),
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Name is required.");
      return;
    }
    const pricePence = poundsToPence(price);
    if (pricePence === null || pricePence < 0) {
      setError("Enter a valid price in pounds.");
      return;
    }

    const weightRaw = productWeightGrams.trim();
    let productWeight: number | null = null;
    if (weightRaw) {
      const grams = Number.parseInt(weightRaw, 10);
      if (!Number.isInteger(grams) || grams < 1 || grams > 30000) {
        setError("Weight must be a whole number of grams between 1 and 30000.");
        return;
      }
      productWeight = grams;
    }

    const weightByClientId = new Map<string, number>();
    for (const variant of variants) {
      if (variant.removed) continue;
      const raw = variant.weightGrams.trim();
      if (variant.trackInventory && !raw) {
        setError("Weight (grams) is required for inventory-tracked variants.");
        return;
      }
      const grams = raw ? Number.parseInt(raw, 10) : 200;
      if (!Number.isInteger(grams) || grams < 1) {
        setError("Weight must be a whole number of grams greater than 0.");
        return;
      }
      weightByClientId.set(variant.clientId, grams);
    }

    const knowledgeNorm = normaliseProductKnowledge({
      usage_instructions: knowledge.usageInstructions,
      ingredients: knowledge.ingredients,
      storage_and_care: knowledge.storageAndCare,
      size_and_fit: knowledge.sizeAndFit,
      allergens_status: knowledge.allergensStatus,
      allergens_text: knowledge.allergensText,
      product_faqs: knowledge.faqs,
    });
    if (!knowledgeNorm.ok) {
      setError(knowledgeNorm.error);
      return;
    }

    setPending(true);
    const supabase = createClient();
    const photo = coverImageUrl(images.map((image) => image.url));
    const desc = description.trim();
    const knowledgePayload = knowledgeNorm.value;

    try {
      let productId = product?.id;

      if (isEdit && productId) {
        const productUpdate = {
          name: trimmedName,
          description: desc || null,
          price_pence: pricePence,
          photo_url: photo,
          active,
          size_class: sizeClass,
          weight_grams: productWeight,
          ...knowledgePayload,
        };
        let { error: updateError } = await supabase
          .from("products")
          .update(productUpdate)
          .eq("id", productId);
        if (updateError && /weight_grams/i.test(updateError.message)) {
          const { weight_grams: _ignored, ...withoutWeight } = productUpdate;
          const retry = await supabase
            .from("products")
            .update(withoutWeight)
            .eq("id", productId);
          updateError = retry.error;
        }
        if (updateError) throw new Error(updateError.message);
      } else {
        const variantsToCreate = variants
          .filter((variant) => !variant.removed)
          .map((variant) => ({
            label: variant.label.trim() || null,
            stock_quantity: Math.max(0, parseIntField(variant.stockQuantity, 0)),
            low_stock_threshold: Math.max(
              0,
              parseIntField(variant.lowStockThreshold, 5),
            ),
            track_inventory: variant.trackInventory,
            weight_grams: weightByClientId.get(variant.clientId) ?? 200,
          }));
        const created = await createProductWithVariants(supabase, {
          businessId,
          name: trimmedName,
          description: desc || null,
          price_pence: pricePence,
          photo_url: photo,
          active,
          size_class: sizeClass,
          weight_grams: productWeight,
          ...knowledgePayload,
          variants: variantsToCreate,
        });
        productId = created.productId;
      }

      if (!productId) throw new Error("Product was not saved.");

      await replaceProductGallery(supabase, {
        productId,
        businessId,
        imageUrls: images.map((image) => image.url),
      });

      if (isEdit) {
        for (const variant of variants) {
          if (variant.removed && variant.id) {
            const { error: deleteError } = await supabase
              .from("product_variants")
              .update({ deleted_at: new Date().toISOString() })
              .eq("id", variant.id);
            if (deleteError) throw new Error(deleteError.message);
            continue;
          }
          if (variant.removed || !productId) continue;

          const nextStock = Math.max(0, parseIntField(variant.stockQuantity, 0));
          const payload = {
            label: variant.label.trim() || null,
            low_stock_threshold: Math.max(
              0,
              parseIntField(variant.lowStockThreshold, 5),
            ),
            track_inventory: variant.trackInventory,
            weight_grams: weightByClientId.get(variant.clientId) ?? 200,
          };

          if (variant.id) {
            const { error: variantUpdateError } = await supabase
              .from("product_variants")
              .update(payload)
              .eq("id", variant.id);
            if (variantUpdateError) throw new Error(variantUpdateError.message);

            // Stock via adjust RPC so reason GUC and UPDATE share one transaction.
            if (
              variant.initialStockQuantity === undefined ||
              nextStock !== variant.initialStockQuantity
            ) {
              const { error: stockError } = await supabase.rpc(
                "adjust_variant_stock",
                {
                  p_variant_id: variant.id,
                  p_stock_quantity: nextStock,
                  p_reason: "manual_adjustment",
                  p_order_id: null,
                },
              );
              if (stockError) throw new Error(stockError.message);
            }
          } else {
            // New rows: trigger records reason "initial" (no GUC needed).
            const { error: variantInsertError } = await supabase
              .from("product_variants")
              .insert({
                ...payload,
                stock_quantity: nextStock,
                product_id: productId,
                business_id: businessId,
                reserved_quantity: 0,
              });
            if (variantInsertError) throw new Error(variantInsertError.message);
          }
        }
      }

      router.push("/dashboard/products");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      <section className="space-y-4 rounded-xl border p-4">
        <div className="space-y-1">
          <Label htmlFor="product-name">Name</Label>
          <Input
            id="product-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            disabled={pending}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="product-description">Description</Label>
          <textarea
            id="product-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            disabled={pending}
            rows={3}
            className="flex w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="product-price">Price (£)</Label>
          <Input
            id="product-price"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            required
            disabled={pending}
            className="max-w-xs"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="product-size-class">Package size</Label>
          <select
            id="product-size-class"
            value={sizeClass}
            onChange={(event) =>
              setSizeClass(parseSizeClass(event.target.value))
            }
            disabled={pending}
            className="flex h-9 w-full max-w-xs rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {SIZE_CLASSES.map((value) => (
              <option key={value} value={value}>
                {SIZE_CLASS_LABELS[value]} — {SIZE_CLASS_HINTS[value]}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            Used for Jelillow delivery pricing. Default is Small.
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="product-weight-grams">Weight (g)</Label>
          <Input
            id="product-weight-grams"
            type="number"
            inputMode="numeric"
            min="1"
            max="30000"
            step="1"
            value={productWeightGrams}
            onChange={(event) => setProductWeightGrams(event.target.value)}
            disabled={pending}
            className="max-w-xs"
          />
          <p className="text-xs text-muted-foreground">
            Leave blank to use a typical weight for this size
          </p>
        </div>
        <ProductGalleryUpload
          images={images}
          onChange={setImages}
          businessId={businessId}
          disabled={pending}
          onUploadingChange={setPhotoUploading}
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
            disabled={pending}
          />
          Active — inactive products are hidden from WhatsApp order matching
        </label>
      </section>

      <ProductKnowledgeFields
        value={knowledge}
        onChange={setKnowledge}
        suggestPending={suggestPending}
        suggestError={suggestError}
        suggestHint={
          isEdit
            ? null
            : "Save the product with a photo first, then use Suggest from photo."
        }
        onSuggestFromPhoto={
          isEdit && product?.id
            ? async () => {
                setSuggestError(null);
                setSuggestPending(true);
                try {
                  const response = await fetch(
                    "/api/dashboard/products/describe",
                    {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        productId: product.id,
                        language: "en",
                        sellerHints: description,
                      }),
                    },
                  );
                  const json = await response.json();
                  if (!response.ok || !json.suggestion) {
                    throw new Error(json.error ?? "Suggestion failed");
                  }
                  const s = json.suggestion as {
                    title?: string;
                    short_description?: string;
                    usage_instructions?: string | null;
                  };
                  if (s.title) setName(s.title);
                  if (s.short_description) setDescription(s.short_description);
                  if (s.usage_instructions) {
                    setKnowledge((k) => ({
                      ...k,
                      usageInstructions: s.usage_instructions ?? k.usageInstructions,
                    }));
                  }
                } catch (caught) {
                  setSuggestError(
                    caught instanceof Error ? caught.message : String(caught),
                  );
                } finally {
                  setSuggestPending(false);
                }
              }
            : undefined
        }
      />

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Variants
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Every product needs at least one option, for example Standard,
              Small or Red. Stock is tracked for each option.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() =>
              setVariants((current) => [
                ...current,
                blankVariant(defaultLowStockThreshold),
              ])
            }
          >
            Add variant
          </Button>
        </div>

        {visibleVariants.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
            No variants. Add one to make this product purchasable.
          </p>
        ) : (
          <div className="space-y-3">
            {visibleVariants.map((variant, index) => (
              <div key={variant.clientId} className="space-y-3 rounded-xl border p-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium">Variant {index + 1}</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      updateVariant(variant.clientId, { removed: true })
                    }
                  >
                    Remove
                  </Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor={`variant-label-${variant.clientId}`}>
                      Label
                    </Label>
                    <Input
                      id={`variant-label-${variant.clientId}`}
                      value={variant.label}
                      onChange={(event) =>
                        updateVariant(variant.clientId, {
                          label: event.target.value,
                        })
                      }
                      placeholder="e.g. Standard, Small, Red"
                      disabled={pending}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`variant-stock-${variant.clientId}`}>
                      Stock
                    </Label>
                    <Input
                      id={`variant-stock-${variant.clientId}`}
                      type="number"
                      min="0"
                      step="1"
                      value={variant.stockQuantity}
                      onChange={(event) =>
                        updateVariant(variant.clientId, {
                          stockQuantity: event.target.value,
                        })
                      }
                      disabled={pending}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`variant-threshold-${variant.clientId}`}>
                      Low stock threshold
                    </Label>
                    <Input
                      id={`variant-threshold-${variant.clientId}`}
                      type="number"
                      min="0"
                      step="1"
                      value={variant.lowStockThreshold}
                      onChange={(event) =>
                        updateVariant(variant.clientId, {
                          lowStockThreshold: event.target.value,
                        })
                      }
                      disabled={pending}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`variant-weight-${variant.clientId}`}>
                      Weight (grams)
                      {variant.trackInventory ? "" : " — optional"}
                    </Label>
                    <Input
                      id={`variant-weight-${variant.clientId}`}
                      type="number"
                      min="1"
                      step="1"
                      value={variant.weightGrams}
                      onChange={(event) =>
                        updateVariant(variant.clientId, {
                          weightGrams: event.target.value,
                        })
                      }
                      placeholder="200"
                      required={variant.trackInventory}
                      disabled={pending}
                    />
                    <p className="text-xs text-muted-foreground">
                      Used for shipping rates. Default 200 g if left blank on
                      untracked variants.
                    </p>
                  </div>
                  <label className="flex items-center gap-2 self-end pb-2 text-sm">
                    <input
                      type="checkbox"
                      checked={variant.trackInventory}
                      onChange={(event) =>
                        updateVariant(variant.clientId, {
                          trackInventory: event.target.checked,
                        })
                      }
                      disabled={pending}
                    />
                    Track inventory
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {error && (
        <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={pending || photoUploading}>
          {pending ? "Saving…" : isEdit ? "Save product" : "Add product"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending || photoUploading}
          onClick={() => router.push("/dashboard/products")}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
