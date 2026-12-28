import type { Metadata } from "next";

import {
  PayResultShell,
  PayStatusIcon,
  PayTrackLink,
  type PayShopBrand,
} from "@/components/brand/pay-result";
import { paidTotalDisplay } from "@/lib/orders/paid-total";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = {
  title: "Order confirmed",
};

interface PaySuccessPageProps {
  searchParams: Promise<{ session_id?: string }>;
}

const DEFAULT_SHOP: PayShopBrand = {
  name: "Jelillow",
  logoUrl: null,
  accentColor: null,
};

type OrderRow = {
  order_ref: string;
  status: string;
  total_pence: number;
  delivery_fee_pence: number | null;
  delivery_method: string | null;
  businesses:
    | {
        name: string;
        logo_url: string | null;
        storefront_accent_color: string | null;
      }
    | {
        name: string;
        logo_url: string | null;
        storefront_accent_color: string | null;
      }[]
    | null;
};

function shopFromOrder(order: OrderRow): PayShopBrand {
  const business = Array.isArray(order.businesses)
    ? order.businesses[0]
    : order.businesses;
  if (!business) return DEFAULT_SHOP;
  return {
    name: business.name || DEFAULT_SHOP.name,
    logoUrl: business.logo_url,
    accentColor: business.storefront_accent_color,
  };
}

export default async function PaySuccessPage({
  searchParams,
}: PaySuccessPageProps) {
  const { session_id: sessionId } = await searchParams;

  if (!sessionId) {
    return (
      <PayResultShell shop={DEFAULT_SHOP}>
        <PayStatusIcon tone="neutral" />
        <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
          Payment submitted
        </h1>
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          Thank you — return to WhatsApp for your order confirmation.
        </p>
      </PayResultShell>
    );
  }

  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select(
      "order_ref, status, total_pence, delivery_fee_pence, delivery_method, businesses(name, logo_url, storefront_accent_color)",
    )
    .eq("stripe_checkout_session_id", sessionId)
    .maybeSingle();

  if (!order) {
    return (
      <PayResultShell shop={DEFAULT_SHOP}>
        <PayStatusIcon tone="warning" />
        <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
          Payment submitted
        </h1>
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          We&apos;re processing your payment. You&apos;ll receive a WhatsApp
          confirmation shortly.
        </p>
      </PayResultShell>
    );
  }

  const row = order as OrderRow;
  const shop = shopFromOrder(row);
  const paid = paidTotalDisplay({
    totalPence: row.total_pence,
    deliveryFeePence: row.delivery_fee_pence,
    deliveryMethod: row.delivery_method,
  });
  const isPaid = row.status === "PAID";
  const isPending =
    row.status === "AWAITING_PAYMENT" ||
    row.status === "PENDING_CONFIRMATION";

  return (
    <PayResultShell shop={shop}>
      <PayStatusIcon
        tone={isPaid ? "success" : isPending ? "warning" : "neutral"}
      />
      <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
        {isPaid ? "Order confirmed" : "Payment submitted"}
      </h1>
      <p className="mt-3 text-sm text-[var(--tf-text-primary)]">
        <strong>{row.order_ref}</strong>
        {" — "}
        {paid.paidLabel}
      </p>
      {paid.deliveryLine ? (
        <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
          {paid.deliveryLine}
        </p>
      ) : null}
      {isPaid ? (
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          Payment received — your order is confirmed. Check WhatsApp for
          details.
        </p>
      ) : isPending ? (
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          Your bank payment is being processed. We&apos;ll confirm your order
          on WhatsApp once it clears.
        </p>
      ) : (
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          Status: {row.status}. Return to WhatsApp if you need help.
        </p>
      )}
      <PayTrackLink orderRef={row.order_ref} />
    </PayResultShell>
  );
}
