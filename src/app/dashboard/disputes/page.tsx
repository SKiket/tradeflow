import Link from "next/link";

import {
  disputeReasonLabel,
  evidenceStatusChipClass,
  evidenceStatusLabel,
  isOpenDisputeStatus,
} from "@/lib/disputes/constants";
import { formatDateTime, formatPence } from "@/lib/orders/display";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { cn } from "@/lib/utils";

import { requireSeller } from "../require-seller";

export default async function DisputesPage() {
  const { supabase, businessId } = await requireSeller();
  const { rows, error } = await fetchAllRows<Record<string, unknown>>(
    (from, to) =>
      supabase
        .from("disputes")
        .select(
          "id, amount_pence, currency, reason, status, evidence_due_by, evidence_status, outcome, created_at, closed_at, unrecovered_pence, orders(id, order_ref)",
        )
        .eq("business_id", businessId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
  );

  if (error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Disputes</h1>
        <p className="text-sm text-destructive">
          Couldn&apos;t load disputes. {error}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="tf-page-heading">Disputes</h1>
        <p className="text-sm text-muted-foreground">
          Payment disputes from customers. Jelillow prepares evidence; you
          confirm before the deadline. Lost disputes (amount + fee) come out of
          your payouts.
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No disputes yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {rows.map((row) => {
            const orders = row.orders as
              | { id: string; order_ref: string }
              | { id: string; order_ref: string }[]
              | null;
            const order = Array.isArray(orders) ? orders[0] : orders;
            const open = isOpenDisputeStatus(row.status as string);
            const evidenceStatus = row.evidence_status as string;
            return (
              <li key={row.id as string}>
                <Link
                  href={`/dashboard/disputes/${row.id}`}
                  className="flex flex-col gap-2 px-4 py-3 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--copalla-mint)] sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {order?.order_ref ?? "Unmatched order"} ·{" "}
                      {formatPence(row.amount_pence as number)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {disputeReasonLabel(row.reason as string | null)} ·{" "}
                      {open
                        ? `Open — due ${row.evidence_due_by ? formatDateTime(row.evidence_due_by as string) : "n/a"}`
                        : `Closed — ${row.outcome ?? row.status}`}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "inline-flex w-fit shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide whitespace-nowrap",
                      evidenceStatusChipClass(evidenceStatus),
                    )}
                  >
                    {evidenceStatusLabel(evidenceStatus)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
