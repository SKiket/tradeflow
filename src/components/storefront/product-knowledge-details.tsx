import type { PublicStorefrontProduct } from "@/lib/storefront/catalog";

export type ProductKnowledgeBlock = { title: string; body: string };

export function allergenBody(
  status: PublicStorefrontProduct["allergensStatus"],
  allergensText: string | null,
): string {
  if (status === "listed" && allergensText?.trim()) {
    return allergensText.trim();
  }
  if (status === "none_declared") {
    return "The seller declares no allergens.";
  }
  return "The seller has not provided allergen information. Ask the shop before ordering if you have an allergy.";
}

/** Shared blocks for shop cards and the product page — keep wording in step. */
export function buildProductKnowledgeBlocks(
  product: Pick<
    PublicStorefrontProduct,
    | "usageInstructions"
    | "ingredients"
    | "storageAndCare"
    | "sizeAndFit"
    | "allergensStatus"
    | "allergensText"
    | "faqs"
  >,
): ProductKnowledgeBlock[] {
  const blocks: ProductKnowledgeBlock[] = [];
  if (product.usageInstructions?.trim()) {
    blocks.push({
      title: "How to use",
      body: product.usageInstructions.trim(),
    });
  }
  if (product.ingredients?.trim()) {
    blocks.push({ title: "Ingredients", body: product.ingredients.trim() });
  }
  if (product.storageAndCare?.trim()) {
    blocks.push({
      title: "Storage and care",
      body: product.storageAndCare.trim(),
    });
  }
  if (product.sizeAndFit?.trim()) {
    blocks.push({ title: "Size and fit", body: product.sizeAndFit.trim() });
  }
  blocks.push({
    title: "Allergens",
    body: allergenBody(product.allergensStatus, product.allergensText),
  });
  for (const faq of product.faqs) {
    blocks.push({ title: faq.question, body: faq.answer });
  }
  return blocks;
}

/** Collapsed “Product details” on shop catalog cards. */
export function ProductKnowledgeDetails({
  product,
}: {
  product: PublicStorefrontProduct;
}) {
  const blocks = buildProductKnowledgeBlocks(product);
  return (
    <details className="rounded-xl border border-[var(--tf-border)] px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">Product details</summary>
      <div className="mt-2 space-y-3">
        {blocks.map((block) => (
          <div key={`${block.title}-${block.body.slice(0, 24)}`}>
            <p className="font-medium text-[var(--tf-text-secondary)]">
              {block.title}
            </p>
            <p className="mt-1 whitespace-pre-wrap leading-6 text-[var(--tf-text-secondary)]">
              {block.body}
            </p>
          </div>
        ))}
      </div>
    </details>
  );
}

/** Open sections under the description on the product page. */
export function ProductKnowledgeSections({
  product,
}: {
  product: PublicStorefrontProduct;
}) {
  const blocks = buildProductKnowledgeBlocks(product);
  return (
    <div className="mt-6 space-y-5 border-t border-[var(--tf-border)] pt-5">
      {blocks.map((block) => (
        <section key={`${block.title}-${block.body.slice(0, 24)}`}>
          <h2 className="font-[family-name:var(--font-heading)] text-sm font-semibold tracking-[-0.01em] text-[var(--copalla-navy)]">
            {block.title}
          </h2>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-[var(--tf-text-secondary)]">
            {block.body}
          </p>
        </section>
      ))}
    </div>
  );
}

/** True when a lone option has no useful label (stock chip covers it). */
export function isDefaultVariantLabel(label: string | null | undefined): boolean {
  const trimmed = label?.trim() ?? "";
  return !trimmed || trimmed.toLowerCase() === "standard";
}
