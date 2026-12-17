import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { LegalLinks } from "@/components/brand/legal-links";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Jelillow",
  description: "Sell on WhatsApp. Get paid. Stay in control.",
};

const COPY = {
  en: {
    heading: "Sell on WhatsApp. Get paid. Stay in control.",
    sub: "Your shop link, orders, payments and customer chats in one place.",
    signIn: "Sign in",
    points: [
      "Share one shop link",
      "Customers order and pay securely",
      "Replies in their language, English and French",
    ],
    productLine: "A Copalla product",
  },
  fr: {
    heading: "Vendez sur WhatsApp. Soyez payé. Gardez le contrôle.",
    sub: "Votre lien boutique, commandes, paiements et chats clients au même endroit.",
    signIn: "Se connecter",
    points: [
      "Partagez un seul lien boutique",
      "Les clients commandent et paient en toute sécurité",
      "Réponses dans leur langue, anglais et français",
    ],
    productLine: "Un produit Copalla",
  },
} as const;

function resolveLang(acceptLanguage: string | null): "en" | "fr" {
  const primary = (acceptLanguage ?? "en").split(",")[0]?.trim().toLowerCase() ?? "en";
  return primary.startsWith("fr") ? "fr" : "en";
}

export default async function Home() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/dashboard");

  const headerStore = await headers();
  const lang = resolveLang(headerStore.get("accept-language"));
  const copy = COPY[lang];

  return (
    <main
      data-tf-home
      className="flex flex-1 flex-col bg-[var(--tf-bg-page)] text-[var(--tf-text-primary)]"
    >
      <div className="relative flex flex-1 flex-col overflow-hidden">
        {/* Soft mint wash — desktop only; keeps heading on solid off-white left. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 hidden md:block"
          style={{
            background:
              "linear-gradient(105deg, var(--tf-bg-page) 0%, var(--tf-bg-page) 42%, color-mix(in srgb, var(--copalla-mint) 15%, var(--tf-bg-page)) 100%)",
          }}
        />

        <div className="relative mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 pb-0 pt-8 sm:px-8 sm:pt-10">
          <header className="flex items-center justify-between gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- brand SVG logo; not a photo */}
            <img
              src="/brand/jelillow-logo-horizontal-primary.svg"
              alt="Jelillow"
              width={200}
              height={60}
              className="h-auto w-[160px] sm:w-[200px]"
            />
            <h1 className="sr-only">Jelillow</h1>
            <Link
              href="/login"
              className="hidden text-sm font-semibold text-[var(--copalla-navy)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)] sm:inline-flex"
            >
              {copy.signIn}
            </Link>
          </header>

          <section className="grid flex-1 items-center gap-10 py-12 sm:py-16 md:grid-cols-2 md:gap-14 md:py-20">
            <div className="min-w-0">
              <h2 className="max-w-[20ch] font-[family-name:var(--font-heading)] text-[1.75rem] font-bold leading-tight tracking-[-0.02em] text-[var(--copalla-navy)] sm:text-4xl sm:leading-[1.15] md:text-[2.5rem]">
                {copy.heading}
              </h2>
              <span
                aria-hidden
                className="mt-4 block h-1 w-14 rounded-full bg-[var(--copalla-amber)]"
              />
              <p className="mt-5 max-w-xl text-base leading-relaxed text-[var(--tf-text-secondary)] sm:text-lg">
                {copy.sub}
              </p>
              <Link
                href="/login"
                data-tf-home-signin
                className="mt-8 inline-flex h-12 w-full max-w-xs items-center justify-center rounded-lg bg-[var(--copalla-navy)] px-5 text-sm font-semibold text-[var(--copalla-white)] transition-colors hover:bg-[var(--copalla-navy-mid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)] sm:w-auto sm:min-w-[10rem]"
              >
                {copy.signIn}
              </Link>
            </div>

            <div className="hidden justify-center md:flex md:justify-end">
              <div className="flex size-[min(100%,17.5rem)] items-center justify-center rounded-2xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-8 shadow-[0_12px_40px_color-mix(in_srgb,var(--copalla-navy)_10%,transparent)] lg:size-[17.5rem]">
                {/* eslint-disable-next-line @next/next/no-img-element -- decorative brand mark */}
                <img
                  src="/brand/jelillow-app-icon.svg"
                  alt=""
                  width={220}
                  height={220}
                  className="h-auto w-full max-w-[14rem]"
                />
              </div>
            </div>
          </section>
        </div>
      </div>

      <section
        aria-label="Highlights"
        className="border-t-2 border-[var(--tf-accent-mint)] bg-[var(--tf-bg-hero)] px-6 py-10 text-[var(--tf-text-on-navy)] sm:px-8 sm:py-14"
      >
        <ul className="mx-auto grid w-full max-w-6xl gap-6 sm:grid-cols-3 sm:gap-10">
          {copy.points.map((point) => (
            <li
              key={point}
              className="flex gap-3 text-sm leading-snug sm:text-base sm:leading-relaxed"
            >
              <span
                aria-hidden
                className="mt-1.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--copalla-mint)_22%,transparent)]"
              >
                <span className="size-2 rounded-full bg-[var(--tf-accent-mint)]" />
              </span>
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </section>

      <footer className="bg-[var(--copalla-navy-deep)] px-6 py-8 text-[var(--tf-text-on-navy)] sm:px-8">
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-5 sm:flex-row sm:items-center sm:justify-between">
          {/* eslint-disable-next-line @next/next/no-img-element -- brand SVG wordmark on navy */}
          <img
            src="/brand/jelillow-wordmark-white.svg"
            alt=""
            width={120}
            height={28}
            className="h-7 w-auto opacity-95"
          />
          <div className="flex flex-col items-center gap-2 text-center sm:items-end sm:text-right">
            <LegalLinks
              className="text-xs text-[color:color-mix(in_srgb,var(--copalla-white)_85%,transparent)]"
              linkClassName="underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
            />
            <p className="text-[11px] text-[color:color-mix(in_srgb,var(--copalla-white)_65%,transparent)]">
              {copy.productLine}
            </p>
          </div>
        </div>
      </footer>
    </main>
  );
}
