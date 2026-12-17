"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

import { LegalFooter } from "@/components/brand/legal-footer";
import { formatPence } from "@/lib/orders/display";
import type {
  PublicProductPage,
  StockStatus,
} from "@/lib/storefront/catalog";
import { shopUrl } from "@/lib/storefront/url";

import { NodesRingMotif } from "../../nodes-ring";
import { useCart } from "../../cart-provider";

const STOCK_LABEL: Record<StockStatus, string> = {
  in_stock: "In stock",
  low_stock: "Low stock",
  out_of_stock: "Out of stock",
};

export function ProductView({ page }: { page: PublicProductPage }) {
  const { storefront, product } = page;
  const cart = useCart();
  const [selectedId, setSelectedId] = useState(product.variants[0]?.id ?? "");
  const image = product.photoUrl || product.imageUrls[0] || null;
  const imgRef = useRef<HTMLImageElement>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageFailed, setImageFailed] = useState(!image);
  const selected =
    product.variants.find((variant) => variant.id === selectedId) ??
    product.variants[0];
  const hasVariants = product.variants.length > 1;
  const stockStatus = selected?.stockStatus ?? null;
  const showImage = Boolean(image) && !imageFailed;
  const shopHref = shopUrl({ slug: storefront.slug });

  useEffect(() => {
    if (!image) {
      setImageFailed(true);
      setImageLoaded(false);
      return;
    }
    setImageFailed(false);
    setImageLoaded(false);
    let cancelled = false;
    const check = () => {
      if (cancelled) return;
      const img = imgRef.current;
      if (!img || !img.complete) return;
      if (img.naturalWidth > 0) setImageLoaded(true);
      else setImageFailed(true);
    };
    check();
    const t = window.setTimeout(check, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [image]);

  return (
    <div className="mx-auto min-h-full w-full max-w-lg px-4 pb-10 pt-6 md:max-w-6xl md:px-6">
      <Link
        href={shopHref}
        className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
      >
        ← Back to catalog
      </Link>

      <div className="mt-5 grid gap-6 md:grid-cols-2 md:items-start md:gap-10">
        <div className="tf-product-slot relative aspect-square overflow-hidden rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-page)]">
          <div className="absolute inset-0 flex items-center justify-center" aria-hidden>
            <NodesRingMotif className="h-1/2 w-1/2" />
          </div>
          {showImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={imgRef}
              src={image ?? ""}
              alt={product.name}
              className={`relative z-[1] h-full w-full object-cover transition-opacity ${
                imageLoaded ? "opacity-100" : "opacity-0"
              }`}
              onLoad={() => setImageLoaded(true)}
              onError={() => {
                setImageFailed(true);
                setImageLoaded(false);
              }}
            />
          ) : null}
        </div>

        <div className="rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-5 shadow-[0_4px_20px_color-mix(in_srgb,var(--copalla-navy)_6%,transparent)] md:p-6">
          <p className="text-sm text-[var(--tf-text-secondary)]">
            {storefront.name}
          </p>
          <h1 className="mt-2 font-[family-name:var(--font-heading)] text-2xl font-semibold tracking-[-0.3px] text-[var(--copalla-navy)]">
            {product.name}
          </h1>
          <p className="mt-2 font-sans text-xl font-bold tabular-nums text-[var(--copalla-navy)]">
            {formatPence(product.pricePence)}
          </p>
          {stockStatus ? (
            <span className="tf-stock-pill mt-3" data-status={stockStatus}>
              {STOCK_LABEL[stockStatus]}
            </span>
          ) : null}
          {product.description?.trim() ? (
            <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-[var(--tf-text-secondary)]">
              {product.description.trim()}
            </p>
          ) : null}

          {hasVariants ? (
            <label className="mt-5 block space-y-1.5">
              <span className="text-sm font-medium text-[var(--tf-text-secondary)]">
                Option
              </span>
              <select
                value={selectedId}
                onChange={(event) => setSelectedId(event.target.value)}
                className="h-11 w-full rounded-full border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
              >
                {product.variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.label?.trim() || "Standard"}
                    {variant.stockStatus === "out_of_stock"
                      ? " — out of stock"
                      : variant.stockStatus === "low_stock"
                        ? " — low stock"
                        : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : product.variants.length > 0 ? (
            <ul className="mt-4 space-y-1 text-sm text-[var(--tf-text-secondary)]">
              {product.variants.map((variant) => (
                <li key={variant.id}>
                  {variant.label?.trim() || "Standard"}
                  {variant.stockStatus === "out_of_stock"
                    ? " — out of stock"
                    : variant.stockStatus === "low_stock"
                      ? " — low stock"
                      : variant.stockStatus === "in_stock"
                        ? " — in stock"
                        : ""}
                </li>
              ))}
            </ul>
          ) : null}

          {selected ? (
            <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => cart.add(selected.id)}
                className="tf-storefront-cta flex min-h-11 w-full items-center justify-center rounded-full px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
              >
                Add to cart
                {hasVariants && selected.label ? ` · ${selected.label}` : ""}
              </button>
              {selected.orderUrl ? (
                <a
                  href={selected.orderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-11 w-full items-center justify-center rounded-full border border-[var(--copalla-navy)] bg-transparent px-3 text-sm font-semibold text-[var(--copalla-navy)] hover:bg-[color-mix(in_srgb,var(--copalla-navy)_6%,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
                >
                  Order via WhatsApp
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <LegalFooter className="mt-10 border-t border-[var(--tf-border)]" />
    </div>
  );
}
