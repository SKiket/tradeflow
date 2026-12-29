import type { Metadata } from "next";
import { headers } from "next/headers";

import {
  PayResultShell,
  PayStatusIcon,
  PayTrackLink,
  type PayShopBrand,
} from "@/components/brand/pay-result";
import { t, type SupportedLang } from "@/lib/i18n";
import {
  preferredLanguageFromJoin,
  resolvePayPageLang,
} from "@/lib/i18n/pay-page";
import { paidTotalDisplay } from "@/lib/orders/paid-total";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadTrackingToken } from "@/lib/tracking/token";

interface PaySuccessPageProps {
  searchParams: Promise<{ session_id?: string }>;
}

const DEFAULT_SHOP: PayShopBrand = {
  name: "Jelillow",
  logoUrl: null,
  accentColor: null,
};

type OrderRow = {
  id: string;
  order_ref: string;
  status: string;
  total_pence: number;
  delivery_fee_pence: number | null;
  delivery_method: string | null;
  customers:
    | { preferred_language: string | null }
    | { preferred_language: string | null }[]
    | null;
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

async function loadSuccessOrder(sessionId: string | undefined) {
  if (!sessionId) return null;
  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select(
      "id, order_ref, status, total_pence, delivery_fee_pence, delivery_method, customers(preferred_language), businesses(name, logo_url, storefront_accent_color)",
    )
    .eq("stripe_checkout_session_id", sessionId)
    .maybeSingle();
  return (order as OrderRow | null) ?? null;
}

async function successPageLang(
  sessionId: string | undefined,
): Promise<{ lang: SupportedLang; order: OrderRow | null }> {
  const [order, headerList] = await Promise.all([
    loadSuccessOrder(sessionId),
    headers(),
  ]);
  return {
    order,
    lang: resolvePayPageLang({
      customerPreferredLanguage: preferredLanguageFromJoin(order?.customers),
      acceptLanguage: headerList.get("accept-language"),
    }),
  };
}

export async function generateMetadata({
  searchParams,
}: PaySuccessPageProps): Promise<Metadata> {
  const { session_id: sessionId } = await searchParams;
  const { lang } = await successPageLang(sessionId);
  return { title: t("pay.order_confirmed", lang) };
}

export default async function PaySuccessPage({
  searchParams,
}: PaySuccessPageProps) {
  const { session_id: sessionId } = await searchParams;
  const { lang, order } = await successPageLang(sessionId);

  if (!sessionId) {
    return (
      <PayResultShell shop={DEFAULT_SHOP} lang={lang}>
        <PayStatusIcon tone="neutral" />
        <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
          {t("pay.payment_submitted", lang)}
        </h1>
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          {t("pay.thank_you_whatsapp", lang)}
        </p>
      </PayResultShell>
    );
  }

  if (!order) {
    return (
      <PayResultShell shop={DEFAULT_SHOP} lang={lang}>
        <PayStatusIcon tone="warning" />
        <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
          {t("pay.payment_submitted", lang)}
        </h1>
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          {t("pay.processing_payment", lang)}
        </p>
      </PayResultShell>
    );
  }

  const trackingToken = await loadTrackingToken(createAdminClient(), order.id);
  const shop = shopFromOrder(order);
  const paid = paidTotalDisplay({
    totalPence: order.total_pence,
    deliveryFeePence: order.delivery_fee_pence,
    deliveryMethod: order.delivery_method,
    lang,
  });
  const isPaid = order.status === "PAID";
  const isPending =
    order.status === "AWAITING_PAYMENT" ||
    order.status === "PENDING_CONFIRMATION";

  return (
    <PayResultShell shop={shop} lang={lang}>
      <PayStatusIcon
        tone={isPaid ? "success" : isPending ? "warning" : "neutral"}
      />
      <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
        {isPaid ? t("pay.order_confirmed", lang) : t("pay.payment_submitted", lang)}
      </h1>
      <p className="mt-3 text-sm text-[var(--tf-text-primary)]">
        <strong>{order.order_ref}</strong>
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
          {t("pay.payment_received_details", lang)}
        </p>
      ) : isPending ? (
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          {t("pay.bank_processing", lang)}
        </p>
      ) : (
        <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
          {t("pay.status_fallback", lang, { status: order.status })}
        </p>
      )}
      <PayTrackLink
        orderRef={order.order_ref}
        trackingToken={trackingToken}
        lang={lang}
      />
    </PayResultShell>
  );
}
