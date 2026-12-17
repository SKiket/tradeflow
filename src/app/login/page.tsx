import { LegalLinks } from "@/components/brand/legal-links";

import { LoginForm } from "./login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  return (
    <main
      data-tf-login
      className="flex flex-1 flex-col items-center justify-center bg-[var(--tf-bg-page)] px-6 py-12 text-[var(--tf-text-primary)]"
    >
      <div className="w-full max-w-sm space-y-8">
        <div className="space-y-3 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- brand SVG logo; not a photo */}
          <img
            src="/brand/jelillow-logo-horizontal-primary.svg"
            alt="Jelillow"
            width={160}
            height={48}
            className="mx-auto h-auto w-[160px]"
          />
          <h1 className="sr-only">Jelillow</h1>
          <p className="text-sm leading-relaxed text-[var(--tf-text-secondary)]">
            Sign in with a magic link — no password required.
          </p>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            That link may have expired or been opened in a different browser —
            request a new one.
          </p>
        ) : null}
        <LoginForm />
        <LegalLinks
          className="pt-2 text-center text-xs text-[var(--tf-text-muted)]"
          linkClassName="underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
        />
      </div>
    </main>
  );
}
