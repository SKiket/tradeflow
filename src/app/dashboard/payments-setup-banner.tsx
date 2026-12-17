import Link from "next/link";

/** Seller banner when Connect cannot take destination card payments yet. */
export function PaymentsSetupBanner() {
  return (
    <div
      role="status"
      className="border-b border-[var(--tf-border)] border-l-4 border-l-[var(--copalla-amber)] bg-tradeflow-status-warning px-4 py-3 text-tradeflow-status-warning-text md:px-6"
    >
      <p className="text-sm font-semibold">Finish your payment setup</p>
      <p className="mt-1 text-sm text-[var(--tf-text-primary)]">
        Buyers cannot pay by card until Stripe charges and transfers are
        enabled.{" "}
        <Link
          href="/dashboard/settings#stripe"
          className="font-medium text-[var(--copalla-navy)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
        >
          Continue Stripe onboarding
        </Link>
        .
      </p>
    </div>
  );
}
