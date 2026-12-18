import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-full flex-1 flex-col items-center justify-center bg-[var(--tf-bg-page)] px-6 py-16 text-center text-[var(--tf-text-primary)]">
      {/* eslint-disable-next-line @next/next/no-img-element -- brand SVG logo; not a photo */}
      <img
        src="/brand/jelillow-logo-horizontal-primary.svg"
        alt="Jelillow"
        width={180}
        height={54}
        className="h-auto w-[160px] sm:w-[180px]"
      />
      <h1 className="mt-10 font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.02em] text-[var(--copalla-navy)] sm:text-3xl">
        We can&apos;t find that page
      </h1>
      <p className="mt-3 max-w-sm text-sm leading-relaxed text-[var(--tf-text-secondary)] sm:text-base">
        The link may be wrong, or the page may have moved.
      </p>
      <Link
        href="/"
        className="mt-8 inline-flex h-11 items-center justify-center rounded-full bg-[var(--copalla-amber)] px-6 text-sm font-semibold text-[var(--copalla-navy)] transition-colors hover:bg-[var(--copalla-orange)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
      >
        Go to Jelillow
      </Link>
    </main>
  );
}
