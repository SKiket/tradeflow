import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { SignOutButton } from "@/app/dashboard/sign-out-button";
import { getPostAuthPath } from "@/lib/auth/redirect";
import { resolveLang, t } from "@/lib/i18n";
import {
  formatPricingMoney,
  getActivePricing,
  pricingPlanSummary,
} from "@/lib/pricing/config";
import { createClient } from "@/lib/supabase/server";

import { OnboardingWizard, type OnboardingStep } from "./onboarding-wizard";

type OnboardingPageProps = {
  searchParams: Promise<{ step?: string; add?: string }>;
};

export default async function OnboardingPage({
  searchParams,
}: OnboardingPageProps) {
  const supabase = await createClient();
  const destination = await getPostAuthPath(supabase);
  const { step, add } = await searchParams;
  const addingAnother = add === "1";
  const initialStep: OnboardingStep =
    step === "B" || step === "C" || step === "D" ? step : "A";

  if (destination === "/login") redirect("/login");
  if (destination === "/dashboard" && !step && !addingAnother) {
    redirect("/dashboard");
  }

  let pricingCopy:
    | {
        trialDays: number;
        monthlyLabel: string;
        orderFeeLabel: string;
        planSummary: string;
        chargeOrderFeeDuringTrial: boolean;
      }
    | undefined;
  try {
    const pricing = await getActivePricing();
    const pct = (pricing.orderFeeBps / 100).toFixed(
      pricing.orderFeeBps % 100 === 0 ? 0 : 1,
    );
    pricingCopy = {
      trialDays: pricing.trialDays,
      monthlyLabel: formatPricingMoney(pricing.monthlyFeePence),
      orderFeeLabel: `${pct}% + ${formatPricingMoney(pricing.orderFeeFixedPence)}`,
      planSummary: pricingPlanSummary(pricing),
      chargeOrderFeeDuringTrial: pricing.chargeOrderFeeDuringTrial,
    };
  } catch {
    pricingCopy = undefined;
  }

  const lang = resolveLang((await headers()).get("accept-language"));

  return (
    <main className="flex flex-1 flex-col p-6">
      <div className="mb-6 flex flex-col items-end gap-2 text-right sm:flex-row-reverse sm:items-center sm:justify-start sm:gap-3">
        <SignOutButton />
        <p className="text-sm text-[var(--tf-text-muted)]">
          {t("onboarding.wrong_account", lang)}
        </p>
      </div>
      <div className="flex flex-1 items-center justify-center">
        <OnboardingWizard
          initialStep={initialStep}
          addingAnother={addingAnother}
          pricingCopy={pricingCopy}
        />
      </div>
    </main>
  );
}
