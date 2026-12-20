import { labelCopy, type LabelLang } from "@/lib/orders/label-copy";

export function PrintAllLabels({
  lang,
  orderIds,
  allToday = false,
}: {
  lang: LabelLang;
  orderIds?: string[];
  allToday?: boolean;
}) {
  const copy = labelCopy(lang);
  const href = allToday
    ? "/api/orders/labels/print?all=1"
    : orderIds?.length
      ? `/api/orders/labels/print?orderIds=${encodeURIComponent(orderIds.join(","))}`
      : null;
  if (!href) return null;
  return (
    <a
      href={href}
      className="inline-flex h-9 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium text-[var(--copalla-navy)] hover:bg-[color-mix(in_srgb,var(--copalla-navy)_6%,white)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
      data-tf-print-all-labels
    >
      {copy.printAll}
    </a>
  );
}
