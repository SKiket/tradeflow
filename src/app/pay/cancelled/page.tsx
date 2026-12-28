import type { Metadata } from "next";
import { headers } from "next/headers";

import {
  PayResultShell,
  PayStatusIcon,
} from "@/components/brand/pay-result";
import { t, type SupportedLang } from "@/lib/i18n";
import {
  preferredLanguageFromJoin,
  resolvePayPageLang,
} from "@/lib/i18n/pay-page";
import { createAdminClient } from "@/lib/supabase/admin";

interface PayCancelledPageProps {
  searchParams: Promise<{ order_ref?: string }>;
}

const DEFAULT_SHOP = {
  name: "Jelillow",
  logoUrl: null,
  accentColor: null,
};

async function cancelledCustomerLang(
  orderRef: string | undefined,
): Promise<string | null> {
  const ref = orderRef?.trim();
  if (!ref) return null;
  const supabase = createAdminClient();
  const { data: order } = await supabase
    .from("orders")
    .select("customers(preferred_language)")
    .eq("order_ref", ref)
    .maybeSingle();
  if (!order) return null;
  return preferredLanguageFromJoin(
    (
      order as {
        customers:
          | { preferred_language: string | null }
          | { preferred_language: string | null }[]
          | null;
      }
    ).customers,
  );
}

async function cancelledPageLang(
  orderRef: string | undefined,
): Promise<SupportedLang> {
  const [customerPreferredLanguage, headerList] = await Promise.all([
    cancelledCustomerLang(orderRef),
    headers(),
  ]);
  return resolvePayPageLang({
    customerPreferredLanguage,
    acceptLanguage: headerList.get("accept-language"),
  });
}

export async function generateMetadata({
  searchParams,
}: PayCancelledPageProps): Promise<Metadata> {
  const { order_ref: orderRef } = await searchParams;
  const lang = await cancelledPageLang(orderRef);
  return { title: t("pay.payment_cancelled", lang) };
}

export default async function PayCancelledPage({
  searchParams,
}: PayCancelledPageProps) {
  const { order_ref: orderRef } = await searchParams;
  const lang = await cancelledPageLang(orderRef);

  return (
    <PayResultShell shop={DEFAULT_SHOP} lang={lang}>
      <PayStatusIcon tone="neutral" />
      <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
        {t("pay.payment_cancelled", lang)}
      </h1>
      <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
        {t("pay.cancelled_closed", lang)}
      </p>
      <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
        {t("pay.cancelled_retry", lang)}
      </p>
    </PayResultShell>
  );
}
