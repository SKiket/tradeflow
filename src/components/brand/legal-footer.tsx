import { PoweredByJelillow } from "@/components/brand/powered-by";
import { LegalLinks } from "@/components/brand/legal-links";
import { cn } from "@/lib/utils";

const LEGAL_LINE_EN =
  "Copalla Ltd, registered in England and Wales, company number 16907831. Registered office: 27 Old Gloucester Street, London WC1N 3AX. support@copalla.com";

const PRODUCT_LINE = {
  en: "A Copalla product",
  fr: "Un produit Copalla",
} as const;

export function LegalFooter({
  lang = "en",
  variant = "light",
  className,
  showPoweredBy = true,
}: {
  lang?: "en" | "fr";
  /** light = off-white pages; navy = landing navy footer band */
  variant?: "light" | "navy";
  className?: string;
  showPoweredBy?: boolean;
}) {
  const onNavy = variant === "navy";

  return (
    <footer
      className={cn(
        onNavy
          ? "bg-[var(--copalla-navy-deep)] px-6 py-8 text-[var(--tf-text-on-navy)] sm:px-8"
          : "px-4 py-8 text-[var(--tf-text-muted)]",
        className,
      )}
    >
      <div
        className={cn(
          "mx-auto flex w-full max-w-3xl flex-col gap-4",
          onNavy
            ? "items-center sm:flex-row sm:items-center sm:justify-between"
            : "items-center text-center",
        )}
      >
        {showPoweredBy ? (
          onNavy ? (
            // eslint-disable-next-line @next/next/no-img-element -- brand SVG wordmark on navy
            <img
              src="/brand/jelillow-wordmark-white.svg"
              alt="Jelillow"
              width={120}
              height={28}
              className="h-7 w-auto opacity-95"
            />
          ) : (
            <PoweredByJelillow />
          )
        ) : null}
        <div
          className={cn(
            "flex flex-col gap-2",
            onNavy ? "items-center text-center sm:items-end sm:text-right" : "items-center",
          )}
        >
          <p
            className={cn(
              "text-[11px]",
              onNavy
                ? "text-[color:color-mix(in_srgb,var(--copalla-white)_65%,transparent)]"
                : "text-[var(--tf-text-muted)]",
            )}
          >
            {PRODUCT_LINE[lang]}
          </p>
          <p
            className={cn(
              "max-w-xl text-[10px] leading-relaxed",
              onNavy
                ? "text-[color:color-mix(in_srgb,var(--copalla-white)_55%,transparent)]"
                : "text-[var(--tf-text-muted)]",
            )}
          >
            {LEGAL_LINE_EN}
          </p>
          <LegalLinks
            className={cn(
              "text-[11px]",
              onNavy
                ? "text-[color:color-mix(in_srgb,var(--copalla-white)_85%,transparent)]"
                : "text-[var(--tf-text-muted)]",
            )}
            linkClassName={cn(
              "underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2",
              onNavy
                ? "focus-visible:ring-[var(--copalla-mint)]"
                : "focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-[var(--tf-bg-page)]",
            )}
          />
        </div>
      </div>
    </footer>
  );
}
