"use client";

import { useState } from "react";
import Link from "next/link";

import { formatPence } from "@/lib/orders/display";

import type { CustomerListRow } from "./customers-table";

const PREVIEW = 5;

export function TopCustomers({ customers }: { customers: CustomerListRow[] }) {
  const [showAll, setShowAll] = useState(false);
  if (customers.length === 0) return null;

  const visible = showAll ? customers : customers.slice(0, PREVIEW);
  const canToggle = customers.length > PREVIEW;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Top customers by lifetime value
        </h2>
        {canToggle ? (
          <button
            type="button"
            onClick={() => setShowAll((value) => !value)}
            className="text-sm font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
          >
            {showAll ? "Show less" : "Show all"}
          </button>
        ) : null}
      </div>
      <ol className="overflow-hidden rounded-xl border">
        {visible.map((customer, index) => (
          <li
            key={customer.id}
            className="flex items-center justify-between gap-3 border-b px-4 py-3 last:border-b-0"
          >
            <Link
              href={`/dashboard/customers/${customer.id}`}
              className="min-w-0 font-medium hover:underline"
            >
              <span className="mr-2 text-xs tabular-nums text-muted-foreground">
                {index + 1}.
              </span>
              {customer.name || customer.phone_e164}
            </Link>
            <span className="shrink-0 text-sm tabular-nums">
              {formatPence(customer.lifetime_value_pence)}
              <span className="ml-2 text-muted-foreground">
                {`${customer.order_count} order${customer.order_count === 1 ? "" : "s"}`}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
