export default function TrackingNotFound() {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col items-center justify-center bg-[var(--tf-bg-page)] px-6 py-20 text-center text-[var(--tf-text-primary)]">
      <p className="text-xs font-medium uppercase tracking-wide text-[var(--tf-text-secondary)]">
        Jelillow
      </p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">
        Order not found
      </h1>
      <p className="mt-2 text-sm leading-6 text-[var(--tf-text-secondary)]">
        This tracking link doesn&apos;t match an order. Check the reference
        and try again.
      </p>
    </main>
  );
}
