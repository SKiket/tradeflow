import type { CollectBadge } from "@/lib/orders/collect-badge";
import { statusBadgeClass, statusLabel } from "@/lib/orders/display";
import { cn } from "@/lib/utils";

export function StatusBadge({
  status,
  collect,
}: {
  status: string;
  collect?: CollectBadge | null;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide whitespace-nowrap",
        collect ? collect.className : statusBadgeClass(status),
      )}
    >
      {collect ? collect.label : statusLabel(status)}
    </span>
  );
}
