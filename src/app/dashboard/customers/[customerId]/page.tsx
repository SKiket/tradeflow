import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { marketingConsentLabel } from "@/lib/customers/consent";
import { summarizeCustomerLifetime } from "@/lib/customers/lifetime";
import { formatDateTime, formatPence } from "@/lib/orders/display";
import {
  fetchSellerOrdersList,
  readyForCollectionAtOf,
} from "@/lib/orders/orders-list";

import { OrdersTable, type OrderListRow } from "../../orders/orders-table";
import { requireSeller } from "../../require-seller";
import { CustomerProfileForm } from "./customer-profile-form";
import { CustomerUpcomingBookings } from "./upcoming-bookings";
import { EraseCustomerButton } from "./erase-customer-button";

interface CustomerDetailPageProps {
  params: Promise<{ customerId: string }>;
}

export default async function CustomerDetailPage({
  params,
}: CustomerDetailPageProps) {
  const { customerId } = await params;
  const { supabase, businessId } = await requireSeller();
  const sellerLang = ((await getBusinessSellerLanguage(supabase, businessId)) ?? "en") as
    | "en"
    | "fr";
  const { data: shop } = await supabase
    .from("businesses")
    .select("timezone")
    .eq("id", businessId)
    .maybeSingle();
  const timezone = (shop?.timezone as string | null) || "Europe/London";
  const lang = sellerLang === "fr" ? "fr" : "en";

  const { data: customer } = await supabase
    .from("customers")
    .select(
      "id, name, phone_e164, notes, tags, broadcast_opt_in, deleted_at, booking_payment_override, marketing_opted_in_at, marketing_consent_source, marketing_opted_out_at, anonymised_at",
    )
    .eq("id", customerId)
    .eq("business_id", businessId)
    .maybeSingle();

  if (!customer) notFound();

  const isErased = Boolean(customer.deleted_at);

  const { rows: orderRows, error: ordersError } = await fetchSellerOrdersList(
    supabase,
    businessId,
    customerId,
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
    packed_at: typeof row.packed_at === "string" ? row.packed_at : null,
    ready_for_collection_at: readyForCollectionAtOf(row),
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
            consentLabel={marketingConsentLabel({
              broadcast_opt_in: customer.broadcast_opt_in as boolean | null,
              marketing_opted_in_at:
                (customer.marketing_opted_in_at as string | null) ?? null,
              marketing_consent_source:
                (customer.marketing_consent_source as string | null) ?? null,
              marketing_opted_out_at:
                (customer.marketing_opted_out_at as string | null) ?? null,
            })}
            bookingPaymentOverride={
              customer.booking_payment_override === "full" ||
              customer.booking_payment_override === "deposit"
                ? customer.booking_payment_override
                : ""
            }
            lang={lang}
          />
          <CustomerUpcomingBookings
            supabase={supabase}
            businessId={businessId}
            customerId={customer.id as string}
            timezone={timezone}
            lang={lang}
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
