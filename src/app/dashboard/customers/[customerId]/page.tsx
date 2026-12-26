import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { summarizeCustomerLifetime } from "@/lib/customers/lifetime";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { formatDateTime, formatPence } from "@/lib/orders/display";

import { OrdersTable, type OrderListRow } from "../../orders/orders-table";
import { requireSeller } from "../../require-seller";
import { CustomerProfileForm } from "./customer-profile-form";
import { EraseCustomerButton } from "./erase-customer-button";

interface CustomerDetailPageProps {
  params: Promise<{ customerId: string }>;
}

export default async function CustomerDetailPage({
  params,
}: CustomerDetailPageProps) {
  const { customerId } = await params;
  const { supabase, businessId } = await requireSeller();

  const { data: customer } = await supabase
    .from("customers")
    .select("id, name, phone_e164, notes, tags, broadcast_opt_in, deleted_at")
    .eq("id", customerId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (!customer) notFound();

  const isErased = Boolean(customer.deleted_at);

  const { rows: orderRows, error: ordersError } = await fetchAllRows<
    Record<string, unknown>
  >((from, to) =>
    supabase
      .from("orders")
      .select(
        "id, order_ref, status, total_pence, refunded_amount_pence, created_at, delivery_method",
      )
      .eq("customer_id", customerId)
      .eq("business_id", businessId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
  );

  const lifetime = summarizeCustomerLifetime(
    orderRows.map((row) => ({
      status: row.status as string,
      total_pence: (row.total_pence as number) ?? 0,
      refunded_amount_pence: (row.refunded_amount_pence as number | null) ?? 0,
      created_at: row.created_at as string,
    })),
  );

  const orders: OrderListRow[] = orderRows.map((row) => ({
    id: row.id as string,
    order_ref: row.order_ref as string,
    status: row.status as string,
    total_pence: row.total_pence as number,
    created_at: row.created_at as string,
    customer_phone: customer.phone_e164 as string,
    customer_name: (customer.name as string | null) ?? null,
    delivery_method: (row.delivery_method as string | null) ?? null,
  }));

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div>
        <Link
          href="/dashboard/customers"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          Back to customers
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">
          {(customer.name as string | null) || (customer.phone_e164 as string)}
        </h1>
        {customer.name ? (
          <p className="mt-1 text-sm text-muted-foreground">
            {customer.phone_e164 as string}
          </p>
        ) : null}
        <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border px-4 py-3">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Orders
            </dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {lifetime.order_count}
            </dd>
          </div>
          <div className="rounded-xl border px-4 py-3">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Lifetime
            </dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {formatPence(lifetime.lifetime_value_pence)}
            </dd>
          </div>
          <div className="rounded-xl border px-4 py-3">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Last order
            </dt>
            <dd className="mt-1 text-lg font-semibold">
              {lifetime.last_order_at
                ? formatDateTime(lifetime.last_order_at)
                : "—"}
            </dd>
          </div>
        </dl>
      </div>

      {isErased ? (
        <p className="rounded-xl border px-4 py-3 text-sm text-muted-foreground">
          This customer has been erased. Messages were deleted; orders are kept
          anonymised for tax records.
        </p>
      ) : (
        <>
          <CustomerProfileForm
            customerId={customer.id as string}
            notes={(customer.notes as string | null) ?? ""}
            tags={
              Array.isArray(customer.tags) ? (customer.tags as string[]) : []
            }
            broadcastOptIn={customer.broadcast_opt_in !== false}
          />
          <section className="space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Your data rights
            </h2>
            <EraseCustomerButton
              customerId={customer.id as string}
              customerLabel={
                (customer.name as string | null) ||
                (customer.phone_e164 as string)
              }
            />
          </section>
        </>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Order history
        </h2>
        {ordersError ? (
          <p className="text-sm text-destructive">
            Couldn&apos;t load orders. {ordersError}
          </p>
        ) : (
          <OrdersTable orders={orders} />
        )}
      </section>
    </div>
  );
}
