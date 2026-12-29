import Link from "next/link";
import type { ReactNode } from "react";

import { LegalFooter } from "@/components/brand/legal-footer";
import { tenantAccentStyle } from "@/lib/brand/accent";
import { t, type SupportedLang } from "@/lib/i18n";
import { trackingUrl } from "@/lib/storefront/url";

export type PayShopBrand = {
  name: string;
  logoUrl: string | null;
  accentColor: string | null;
};

export function PayResultShell({
  shop,
  lang = "en",
  children,
}: {
  shop: PayShopBrand;
  lang?: SupportedLang;
  children: ReactNode;
}) {
  const initial = shop.name.trim().slice(0, 1).toUpperCase() || "J";

  return (
    <div
      data-tf-surface="storefront"
      className="mx-auto min-h-full max-w-lg bg-[var(--tf-bg-page)] px-4 py-8 text-[var(--tf-text-primary)]"
      style={tenantAccentStyle(shop.accentColor)}
    >
      <header className="mb-6 flex items-center gap-3">
        {shop.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={shop.logoUrl}
            alt=""
            className="size-12 shrink-0 rounded-2xl object-cover ring-1 ring-[var(--tf-border)]"
          />
        ) : (
          <div
            aria-hidden
            className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--tenant-accent)_28%,white)] font-[family-name:var(--font-heading)] text-sm font-semibold text-[var(--tenant-accent-text)]"
          >
            {initial}
          </div>
        )}
        <p className="min-w-0 truncate font-[family-name:var(--font-heading)] text-base font-semibold tracking-[-0.2px]">
          {shop.name}
        </p>
      </header>

      <div className="rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-5 py-6">
        {children}
      </div>

      <LegalFooter className="mt-8 px-0" lang={lang} />
    </div>
  );
}

export function PayStatusIcon({
  tone,
}: {
  tone: "success" | "warning" | "neutral";
}) {
  const toneClass =
    tone === "success"
      ? "border-tradeflow-status-success-border bg-tradeflow-status-success text-tradeflow-status-success-text"
      : tone === "warning"
        ? "border-tradeflow-status-warning-border bg-tradeflow-status-warning text-tradeflow-status-warning-text"
        : "border-tradeflow-status-neutral-border bg-tradeflow-status-neutral text-tradeflow-status-neutral-text";

  return (
    <div
      className={`mb-4 flex size-12 items-center justify-center rounded-full border ${toneClass}`}
      aria-hidden
    >
      {tone === "success" ? (
        <svg viewBox="0 0 20 20" className="size-6" fill="none">
          <path
            d="M5 10.5 8.2 13.5 15 6.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : tone === "warning" ? (
        <svg viewBox="0 0 20 20" className="size-6" fill="none">
          <path
            d="M10 5v6M10 14.5h.01"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" className="size-6" fill="none">
          <path
            d="M5 10h10"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      )}
    </div>
  );
}

export function PayTrackLink({
  orderRef,
  trackingToken,
  lang = "en",
}: {
  orderRef: string;
  trackingToken: string;
  lang?: SupportedLang;
}) {
  const url = new URL(trackingUrl(orderRef, trackingToken));
  return (
    <Link
      href={`${url.pathname}${url.search}`}
      className="mt-5 inline-flex min-h-11 w-full items-center justify-center rounded-[12px] bg-[var(--tenant-accent)] px-4 text-sm font-semibold text-[var(--tenant-accent-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tenant-accent)] focus-visible:ring-offset-2"
    >
      {t("pay.track_order", lang)}
    </Link>
  );
}
