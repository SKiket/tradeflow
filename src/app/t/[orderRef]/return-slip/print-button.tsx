"use client";

export function PrintSlipButton() {
  return (
    <button
      type="button"
      className="rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-2 text-sm font-semibold text-[var(--tf-text-primary)]"
      onClick={() => window.print()}
    >
      Print slip
    </button>
  );
}
