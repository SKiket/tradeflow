"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Package, RotateCcw, ShieldCheck } from "lucide-react";

import { LegalFooter } from "@/components/brand/legal-footer";
import { formatPence } from "@/lib/orders/display";
import {
  catalogLine,
  type PublicStorefront,
  type StockStatus,
} from "@/lib/storefront/catalog";
import {
  SHOP_CLOSED_STOREFRONT_DETAIL,
  SHOP_CLOSED_STOREFRONT_HEADLINE,
  SHOP_UNAVAILABLE_STOREFRONT_DETAIL,
  SHOP_UNAVAILABLE_STOREFRONT_HEADLINE,
} from "@/lib/stripe/billing-gate";

import { NodesRingMotif } from "./nodes-ring";
import { useCart } from "./cart-provider";

const STOCK_LABEL: Record<StockStatus, string> = {
  in_stock: "In stock",
  low_stock: "Low stock",
  out_of_stock: "Out of stock",
};

function shopSubheading(storefront: PublicStorefront) {
  const bio = storefront.bio?.trim();
  if (bio) return bio;
  return `Shop ${storefront.name}'s products`;
}

const shellClass = "mx-auto min-h-full w-full max-w-lg md:max-w-6xl";

export function StorefrontView({ storefront }: { storefront: PublicStorefront }) {
  const cart = useCart();
  const totalPence = useMemo(() => {
    return cart.lines.reduce((sum, line) => {
      const found = catalogLine(storefront, line.variantId);
      return found ? sum + found.pricePence * line.quantity : sum;
    }, 0);
  }, [cart.lines, storefront]);

  if (!storefront.takingOrders) {
    const headline = storefront.shopClosed
      ? SHOP_CLOSED_STOREFRONT_HEADLINE
      : SHOP_UNAVAILABLE_STOREFRONT_HEADLINE;
    const detail = storefront.shopClosed
      ? SHOP_CLOSED_STOREFRONT_DETAIL
      : SHOP_UNAVAILABLE_STOREFRONT_DETAIL;
    return (
      <div className={shellClass}>
        <StorefrontHeader storefront={storefront} totalPence={0} showCart={false} />
        <StorefrontHero storefront={storefront} hideBrowse />
        <main className="px-4 pb-8 pt-6 md:px-6">
          <div className="rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-12 text-center">
            <p className="text-base font-semibold">{headline}</p>
            <p className="mt-2 text-sm text-[var(--tf-text-secondary)]">
              {detail}
            </p>
          </div>
        </main>
        <div className="border-t border-[var(--tf-border)] px-4 pb-10 pt-8 md:px-6">
          <p className="text-center font-[family-name:var(--font-heading)] text-lg font-semibold tracking-[-0.3px]">
            {storefront.name}
          </p>
          <LegalFooter className="px-0 pt-4" />
        </div>
      </div>
    );
  }

  const showCart = cart.hydrated && cart.itemCount > 0;

  return (
    <div className={shellClass}>
      <StorefrontHeader
        storefront={storefront}
        totalPence={totalPence}
        itemCount={cart.itemCount}
        showCart={showCart}
      />
      <StorefrontHero storefront={storefront} />
      <TrustStrip hasReturnsPolicy={storefront.hasReturnsPolicy} />

      <main id="catalog" className="space-y-6 px-4 pb-8 pt-6 md:px-6">
        <ShopInfoSection
          deliveryInfo={storefront.deliveryInfo}
          shopFaq={storefront.shopFaq}
        />
        <h2 className="mb-1 text-[11px] font-semibold uppercase tracking-[0.22em] text-[var(--tf-text-muted)]">
          Products
        </h2>
        {storefront.products.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-12 text-center">
            <p className="text-base font-semibold">No products available</p>
            <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
              {storefront.name} hasn&apos;t listed any items yet. Check back
              soon.
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-6 lg:grid-cols-3">
            {storefront.products.map((product) => (
              <li
                key={`${product.name}-${product.variants[0]?.id ?? product.pricePence}`}
              >
                <ProductCard product={product} />
              </li>
            ))}
          </ul>
        )}
      </main>

      <div className="border-t border-[var(--tf-border)] px-4 pb-28 pt-8 md:px-6 md:pb-10">
        <p className="text-center font-[family-name:var(--font-heading)] text-lg font-semibold tracking-[-0.3px]">
          {storefront.name}
        </p>
        <LegalFooter className="px-0 pt-4" />
      </div>

      {showCart ? (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-[var(--tf-border)] tf-cart-bar px-4 py-3 backdrop-blur md:hidden">
          <div className="mx-auto flex max-w-lg items-center justify-between gap-3">
            <div>
              <p className="font-sans text-sm font-medium">
                {cart.itemCount} item{cart.itemCount === 1 ? "" : "s"}
              </p>
              <p className="font-sans text-base font-semibold tabular-nums">
                {formatPence(totalPence)}
              </p>
            </div>
            <Link
              href={`/s/${storefront.slug}/checkout`}
              className="tf-storefront-cta flex min-h-11 items-center justify-center rounded-full px-5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
            >
              Checkout
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StorefrontHeader({
  storefront,
  totalPence,
  itemCount = 0,
  showCart,
}: {
  storefront: PublicStorefront;
  totalPence: number;
  itemCount?: number;
  showCart: boolean;
}) {
  const [logoFailed, setLogoFailed] = useState(false);
  const showLogo = Boolean(storefront.logoUrl) && !logoFailed;

  return (
    <header className="flex items-center gap-3 border-b border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-3 md:px-6">
      {showLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={storefront.logoUrl ?? ""}
          alt=""
          className="size-10 shrink-0 rounded-xl object-cover ring-1 ring-[var(--tf-border)]"
          onError={() => setLogoFailed(true)}
        />
      ) : (
        <div
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--tenant-accent) 28%, var(--copalla-white))",
            color: "var(--tenant-accent-text)",
            fontFamily: "var(--font-heading)",
          }}
        >
          {storefront.name.slice(0, 1).toUpperCase()}
        </div>
      )}
      <p className="min-w-0 flex-1 truncate font-[family-name:var(--font-heading)] text-base font-semibold tracking-[-0.2px]">
        {storefront.name}
      </p>
      {showCart ? (
        <Link
          href={`/s/${storefront.slug}/checkout`}
          className="tf-storefront-cta hidden min-h-11 shrink-0 items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 md:inline-flex"
        >
          <span>
            {itemCount} item{itemCount === 1 ? "" : "s"}
          </span>
          <span className="font-sans tabular-nums" aria-hidden>
            ·
          </span>
          <span className="font-sans tabular-nums">{formatPence(totalPence)}</span>
        </Link>
      ) : null}
    </header>
  );
}

function StorefrontHero({
  storefront,
  hideBrowse = false,
}: {
  storefront: PublicStorefront;
  hideBrowse?: boolean;
}) {
  const [bannerFailed, setBannerFailed] = useState(false);
  const showBanner = Boolean(storefront.bannerUrl) && !bannerFailed;
  const subheading = shopSubheading(storefront);

  return (
    <section className="relative overflow-hidden">
      {showBanner ? (
        <>
          <div className="absolute inset-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={storefront.bannerUrl ?? ""}
              alt=""
              className="h-full w-full object-cover"
              onError={() => setBannerFailed(true)}
            />
          </div>
          <div className="tf-hero-scrim absolute inset-0" />
        </>
      ) : (
        <div className="tf-storefront-hero absolute inset-0">
          <div className="pointer-events-none absolute -right-6 top-4 h-52 w-52 md:right-8 md:top-1/2 md:h-64 md:w-64 md:-translate-y-1/2">
            <NodesRingMotif className="h-full w-full" />
          </div>
        </div>
      )}

      <div
        className={`relative flex min-h-[18rem] flex-col justify-end px-5 pb-8 pt-14 md:min-h-[18rem] md:flex-row md:items-end md:justify-between md:px-8 md:pb-10 md:pt-16 ${
          showBanner ? "text-[var(--tf-text-on-navy)]" : ""
        }`}
      >
        <div className="relative z-10 max-w-xl">
          <h1
            className={`tf-hero-name ${showBanner ? "" : "text-[var(--copalla-navy)]"}`}
          >
            {storefront.name}
          </h1>
          <p
            className={`mt-3 max-w-[22rem] font-sans text-[15px] leading-7 ${
              showBanner
                ? "text-white/90"
                : "text-[var(--tf-text-secondary)]"
            }`}
          >
            {subheading}
          </p>
          {!hideBrowse ? (
            <a
              href="#catalog"
              className="tf-storefront-cta mt-6 inline-flex min-h-11 w-fit items-center justify-center rounded-full px-5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2"
            >
              Browse products
            </a>
          ) : null}
          {!storefront.acceptingOrders ? (
            <p
              className={`mt-4 rounded-xl border px-3 py-2.5 text-sm ${
                showBanner
                  ? "border-white/25 bg-black/25 text-white/90"
                  : "border-[var(--tf-border)] bg-[var(--tf-bg-surface)] text-[var(--tf-text-secondary)]"
              }`}
            >
              WhatsApp ordering isn&apos;t available yet. You can still add items
              to your cart and check out on the web.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function TrustStrip({ hasReturnsPolicy }: { hasReturnsPolicy: boolean }) {
  return (
    <section
      data-tf-trust-strip=""
      className="tf-trust-strip flex flex-wrap gap-x-5 gap-y-2.5 border-b px-4 py-3.5 md:px-6"
    >
      <TrustItem
        icon={<ShieldCheck className="size-4 shrink-0" strokeWidth={1.75} />}
        label="Secure checkout"
      />
      <TrustItem
        icon={<Package className="size-4 shrink-0" strokeWidth={1.75} />}
        label="Tracked delivery"
      />
      {hasReturnsPolicy ? (
        <TrustItem
          icon={<RotateCcw className="size-4 shrink-0" strokeWidth={1.75} />}
          label="Easy returns"
        />
      ) : null}
    </section>
  );
}

function TrustItem({
  icon,
  label,
}: {
  icon: ReactNode;
  label: string;
}) {
  return (
    <div className="flex items-center gap-2 font-sans text-[13px] font-medium text-[var(--tf-text-secondary)]">
      <span className="text-[var(--copalla-navy)]">{icon}</span>
      <span>{label}</span>
    </div>
  );
}

function ProductPhoto({ src }: { src: string | null }) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(!src);

  useEffect(() => {
    if (!src) {
      setFailed(true);
      setLoaded(false);
      return;
    }
    setFailed(false);
    setLoaded(false);
    let cancelled = false;
    const check = () => {
      if (cancelled) return;
      const img = imgRef.current;
      if (!img || !img.complete) return;
      if (img.naturalWidth > 0) setLoaded(true);
      else setFailed(true);
    };
    check();
    const t = window.setTimeout(check, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [src]);

  return (
    <div className="tf-product-slot relative aspect-square overflow-hidden bg-[var(--tf-bg-page)]">
      <div className="absolute inset-0 flex items-center justify-center" aria-hidden>
        <NodesRingMotif className="h-1/2 w-1/2" />
      </div>
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={src}
          alt=""
          className={`relative z-[1] h-full w-full object-cover transition-opacity ${
            loaded ? "opacity-100" : "opacity-0"
          }`}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setFailed(true);
            setLoaded(false);
          }}
        />
      ) : null}
    </div>
  );
}

function ProductGallery({ urls }: { urls: string[] }) {
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const touchStartX = useRef(0);
  const current = urls[index] ?? urls[0] ?? "";
  const showPhoto = Boolean(current) && !failed;

  function goTo(next: number) {
    if (urls.length === 0) return;
    const wrapped = (next + urls.length) % urls.length;
    setIndex(wrapped);
    setFailed(false);
  }

  return (
    <div
      className="tf-product-slot relative aspect-square overflow-hidden"
      data-product-gallery=""
      data-gallery-count={urls.length}
      onTouchStart={(event) => {
        touchStartX.current = event.changedTouches[0]?.clientX ?? 0;
      }}
      onTouchEnd={(event) => {
        const endX = event.changedTouches[0]?.clientX ?? touchStartX.current;
        const delta = endX - touchStartX.current;
        if (delta > 40) goTo(index - 1);
        else if (delta < -40) goTo(index + 1);
      }}
    >
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={current}
          alt=""
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[var(--tf-bg-page)]">
          <NodesRingMotif className="h-1/2 w-1/2" />
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/45 to-transparent px-2 pb-2 pt-8">
        <div className="flex justify-center gap-1.5">
          {urls.map((url, i) => (
            <button
              key={`${url}-${i}`}
              type="button"
              aria-label={`Show photo ${i + 1}`}
              aria-current={i === index ? true : undefined}
              className={`h-1.5 min-h-[44px] min-w-[44px] rounded-full transition-all sm:min-h-0 sm:min-w-0 ${
                i === index
                  ? "w-4 bg-white sm:min-h-[6px]"
                  : "w-1.5 bg-white/60 hover:bg-white/80 sm:min-h-[6px]"
              }`}
              onClick={() => goTo(i)}
            />
          ))}
        </div>
        <div className="flex justify-center gap-1.5 overflow-x-auto">
          {urls.map((url, i) => (
            <button
              key={`thumb-${url}-${i}`}
              type="button"
              aria-label={`Photo ${i + 1}`}
              className={`size-11 shrink-0 overflow-hidden rounded-md border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] ${
                i === index ? "border-white" : "border-white/40"
              }`}
              onClick={() => goTo(i)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ProductKnowledgeDetails({
  product,
}: {
  product: PublicStorefront["products"][number];
}) {
  const blocks: { title: string; body: string }[] = [];
  if (product.usageInstructions?.trim()) {
    blocks.push({ title: "How to use", body: product.usageInstructions.trim() });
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
  if (product.allergensStatus === "listed" && product.allergensText?.trim()) {
    blocks.push({ title: "Allergens", body: product.allergensText.trim() });
  } else if (product.allergensStatus === "none_declared") {
    blocks.push({
      title: "Allergens",
      body: "The seller has declared no allergens. Ask the seller if unsure.",
    });
  } else {
    blocks.push({
      title: "Allergens",
      body: "Allergen information has not been provided. Please ask the seller.",
    });
  }
  for (const faq of product.faqs) {
    blocks.push({ title: faq.question, body: faq.answer });
  }
  if (blocks.length === 0) return null;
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

function ShopInfoSection({
  deliveryInfo,
  shopFaq,
}: {
  deliveryInfo: string | null;
  shopFaq: PublicStorefront["shopFaq"];
}) {
  if (!deliveryInfo && shopFaq.length === 0) return null;
  return (
    <section className="space-y-3 rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4">
      <h2 className="text-base font-semibold">Shop information</h2>
      {deliveryInfo ? (
        <div>
          <p className="text-sm font-medium">Delivery</p>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-[var(--tf-text-secondary)]">
            {deliveryInfo}
          </p>
        </div>
      ) : null}
      {shopFaq.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">FAQ</p>
          {shopFaq.map((faq) => (
            <details
              key={`${faq.question}-${faq.answer.slice(0, 16)}`}
              className="rounded-xl border border-[var(--tf-border)] px-3 py-2 text-sm"
            >
              <summary className="cursor-pointer font-medium">
                {faq.question}
              </summary>
              <p className="mt-2 whitespace-pre-wrap leading-6 text-[var(--tf-text-secondary)]">
                {faq.answer}
              </p>
            </details>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function ProductCard({
  product,
}: {
  product: PublicStorefront["products"][number];
}) {
  const cart = useCart();
  const [selectedId, setSelectedId] = useState(product.variants[0]?.id ?? "");
  const selected =
    product.variants.find((variant) => variant.id === selectedId) ??
    product.variants[0];
  const hasVariants = product.variants.length > 1;
  const stockStatus = selected?.stockStatus ?? null;

  return (
    <article className="scroll-mb-28 flex h-full flex-col overflow-hidden rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] shadow-[0_4px_20px_color-mix(in_srgb,var(--copalla-navy)_6%,transparent)]">
      {product.imageUrls.length >= 2 ? (
        <ProductGallery urls={product.imageUrls} />
      ) : (
        <ProductPhoto src={product.photoUrl} />
      )}
      <div className="flex flex-1 flex-col space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <h3 className="tf-product-name">{product.name}</h3>
            {stockStatus ? (
              <span className="tf-stock-pill" data-status={stockStatus}>
                {STOCK_LABEL[stockStatus]}
              </span>
            ) : null}
          </div>
          <p className="shrink-0 pt-0.5 font-sans text-lg font-bold tabular-nums leading-none text-[var(--copalla-navy)]">
            {formatPence(product.pricePence)}
          </p>
        </div>
        {product.description ? (
          <p className="line-clamp-2 text-sm leading-6 text-[var(--tf-text-secondary)]">
            {product.description}
          </p>
        ) : null}

        <ProductKnowledgeDetails product={product} />

        {hasVariants ? (
          <label className="block space-y-1.5">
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
                  {variant.label ?? "Standard"}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {selected ? (
          <div className="mt-auto grid grid-cols-1 gap-2 sm:grid-cols-2">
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
                {hasVariants && selected.label
                  ? `Order ${selected.label} via WhatsApp`
                  : "Order via WhatsApp"}
              </a>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
