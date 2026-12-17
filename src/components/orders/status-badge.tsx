import { statusBadgeClass, statusLabel } from "@/lib/orders/display";
import { cn } from "@/lib/utils";

export function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide whitespace-nowrap",
        statusBadgeClass(status),
      )}
    >
      {statusLabel(status)}
    </span>
  );
}
