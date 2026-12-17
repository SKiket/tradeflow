import type { Metadata } from "next";
import { connection } from "next/server";
import { notFound } from "next/navigation";

import { resolveOgImageUrl, shareMetadata } from "@/lib/seo/open-graph";
import { fetchPublicProduct } from "@/lib/storefront/catalog";
import { productUrl } from "@/lib/storefront/url";

import { ProductView } from "./product-view";

export const dynamic = "force-dynamic";

interface ProductPageProps {
  params: Promise<{ slug: string; productId: string }>;
}

export async function generateMetadata({
  params,
}: ProductPageProps): Promise<Metadata> {
  const { slug, productId } = await params;
  const page = await fetchPublicProduct(slug, productId);
  if (!page) {
    return { title: "Product not found" };
  }
  const { storefront, product } = page;
  const url = productUrl(
    { slug: storefront.slug },
    { id: product.id },
  );
  const description =
    product.description?.trim() ||
    storefront.bio?.trim() ||
    `${product.name} from ${storefront.name}`;
  const image =
    product.photoUrl ||
    product.imageUrls[0] ||
    storefront.bannerUrl ||
    storefront.logoUrl;
  return shareMetadata({
    title: `${product.name} · ${storefront.name}`,
    description,
    url,
    imageUrl: resolveOgImageUrl(image, storefront.logoUrl),
    imageAlt: product.name,
  });
}

export default async function StorefrontProductPage({
  params,
}: ProductPageProps) {
  await connection();
  const { slug, productId } = await params;
  const page = await fetchPublicProduct(slug, productId);
  if (!page) notFound();

  return <ProductView page={page} />;
}
