export default function TrackingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div
      data-tf-surface="storefront"
      className="min-h-full bg-[var(--tf-bg-page)] text-[var(--tf-text-primary)] antialiased"
    >
      {children}
    </div>
  );
}
