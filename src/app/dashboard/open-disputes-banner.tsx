import Link from "next/link";

export function OpenDisputesBanner({ count }: { count: number }) {
  if (count <= 0) return null;

  const label =
    count === 1
      ? "1 payment dispute needs your attention"
      : `${count} payment disputes need your attention`;

  return (
    <div
      role="alert"
      className="border-b border-[var(--tf-border)] border-l-4 border-l-[var(--copalla-amber)] bg-tradeflow-status-warning px-4 py-3 text-tradeflow-status-warning-text md:px-6"
    >
      <p className="text-sm font-semibold tracking-tight">{label}</p>
      <p className="mt-1 text-sm text-[var(--tf-text-primary)]">
        Review the evidence pack, add any notes, and confirm before the
        deadline. If a dispute is lost, the disputed amount and Stripe dispute
        fee come out of your payouts.
      </p>
      <div className="mt-3">
        <Link
          href="/dashboard/disputes"
          className="inline-flex h-9 items-center rounded-full bg-[var(--copalla-amber)] px-4 text-sm font-semibold text-[var(--copalla-navy)] hover:bg-[var(--copalla-orange)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)] focus-visible:ring-offset-2"
        >
          Open Disputes
        </Link>
      </div>
    </div>
  );
}
