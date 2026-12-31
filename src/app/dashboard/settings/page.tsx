import {
  getActivePricing,
  pricingPlanSummary,
} from "@/lib/pricing/config";
import { sellerBillingStatus } from "@/lib/stripe/billing";
import { parseDispatchDays } from "@/lib/orders/delivery-estimate";
import { DEFAULT_RETURN_WINDOW_DAYS } from "@/lib/orders/return-window";
import { storefrontUrl } from "@/lib/storefront/url";

import { SettingsForm, type SettingsFormValues } from "./settings-form";
import { BookingsToggle } from "./bookings-toggle";
import { EventsToggle } from "./events-toggle";
import { bookingsCopy } from "@/lib/bookings/copy";
import { isBookingsEnabled } from "@/lib/bookings/feature-flag";
import { eventsCopy } from "@/lib/events/copy";
import { isEventsEnabled } from "@/lib/events/feature-flag";
import { YourDataSection } from "./your-data-section";
import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { isMissingColumnError } from "@/lib/orders/delivery-options";

import { requireSeller } from "../require-seller";

type SettingsPageProps = {
  searchParams: Promise<{ billing?: string }>;
};

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const { supabase, businessId } = await requireSeller();
  const { billing } = await searchParams;
  const sellerLang = await getBusinessSellerLanguage(supabase, businessId);
  const missingWeight = await supabase
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .is("weight_grams", null);
  const missingWeightCount =
    missingWeight.error || typeof missingWeight.count !== "number"
      ? 0
      : missingWeight.count;
  const settingsSelect =
    "id, slug, name, logo_url, banner_url, dispatch_address_line1, dispatch_city, dispatch_postcode, returns_policy_text, return_window_days, ai_tone, shop_link_in_chats, shop_faq, delivery_info, delivery_collect_enabled, delivery_standard_enabled, delivery_standard_pence, delivery_free_threshold_pence, default_low_stock_threshold, stripe_connected_account_id, stripe_charges_enabled, stripe_payouts_enabled, stripe_details_submitted, stripe_transfers_capability_active, stripe_customer_id, stripe_subscription_id, stripe_subscription_status, trial_ends_at, whatsapp_phone_e164, storefront_accent_color, closed_at, purge_after, feature_flags";
  const settingsSelectWithSchedule = `${settingsSelect}, dispatch_days, dispatch_cutoff_hour, dispatch_handling_days, next_day_enabled, auto_labels_enabled`;

  let { data, error } = await supabase
    .from("businesses")
    .select(settingsSelectWithSchedule)
    .eq("id", businessId)
    .maybeSingle();
  if (error && /auto_labels_enabled/i.test(error.message)) {
    const retryAuto = await supabase
      .from("businesses")
      .select(
        `${settingsSelect}, dispatch_days, dispatch_cutoff_hour, dispatch_handling_days, next_day_enabled`,
      )
      .eq("id", businessId)
      .maybeSingle();
    data = retryAuto.data as typeof data;
    error = retryAuto.error;
  }
  if (error) {
    const retrySchedule = await supabase
      .from("businesses")
      .select(
        `${settingsSelect}, dispatch_days, dispatch_cutoff_hour, dispatch_handling_days`,
      )
      .eq("id", businessId)
      .maybeSingle();
    if (!retrySchedule.error) {
      data = retrySchedule.data as typeof data;
      error = retrySchedule.error;
    } else {
      const retry = await supabase
        .from("businesses")
        .select(settingsSelect)
        .eq("id", businessId)
        .maybeSingle();
      data = retry.data as typeof data;
      error = retry.error;
    }
  }

  if (error) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Settings</h1>
        <p className="text-sm text-destructive">
          Couldn&apos;t load settings. {error.message}
        </p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-2">
        <h1 className="tf-page-heading">Settings</h1>
        <p className="text-sm text-muted-foreground">Business not found.</p>
      </div>
    );
  }

  const business: SettingsFormValues = {
    id: data.id as string,
    storefrontUrl: storefrontUrl(data.slug as string),
    name: data.name as string,
    dispatch_address_line1:
      (data.dispatch_address_line1 as string | null) ?? null,
    dispatch_city: (data.dispatch_city as string | null) ?? null,
    dispatch_postcode: (data.dispatch_postcode as string | null) ?? null,
    returns_policy_text: (data.returns_policy_text as string | null) ?? null,
    return_window_days:
      (data.return_window_days as number | null) ?? DEFAULT_RETURN_WINDOW_DAYS,
    ai_tone: (data.ai_tone as string) || "friendly",
    shop_link_in_chats:
      data.shop_link_in_chats === "off" ||
      data.shop_link_in_chats === "ask" ||
      data.shop_link_in_chats === "ask_and_suggest"
        ? data.shop_link_in_chats
        : "ask_and_suggest",
    shop_faq: Array.isArray(data.shop_faq)
      ? (data.shop_faq as { question?: string; answer?: string }[])
          .map((item) => ({
            question: typeof item?.question === "string" ? item.question : "",
            answer: typeof item?.answer === "string" ? item.answer : "",
          }))
          .filter((item) => item.question && item.answer)
      : [],
    delivery_info: (data.delivery_info as string | null) ?? null,
    delivery_collect_enabled: data.delivery_collect_enabled !== false,
    collect_address: null,
    collect_hours: null,
    collect_instructions: null,
    collect_flexible: false,
    delivery_standard_enabled: data.delivery_standard_enabled !== false,
    delivery_free_threshold_pence:
      typeof data.delivery_free_threshold_pence === "number"
        ? (data.delivery_free_threshold_pence as number)
        : null,
    dispatch_days: parseDispatchDays(
      (data as { dispatch_days?: unknown }).dispatch_days,
    ),
    dispatch_cutoff_hour:
      typeof (data as { dispatch_cutoff_hour?: unknown }).dispatch_cutoff_hour ===
      "number"
        ? ((data as { dispatch_cutoff_hour: number }).dispatch_cutoff_hour)
        : 15,
    dispatch_handling_days:
      typeof (data as { dispatch_handling_days?: unknown })
        .dispatch_handling_days === "number"
        ? ((data as { dispatch_handling_days: number }).dispatch_handling_days)
        : 0,
    next_day_enabled:
      (data as { next_day_enabled?: unknown }).next_day_enabled === true,
    auto_labels_enabled:
      (data as { auto_labels_enabled?: unknown }).auto_labels_enabled !== false,
    default_low_stock_threshold:
      (data.default_low_stock_threshold as number | null) ?? 5,
    stripe_connected_account_id:
      (data.stripe_connected_account_id as string | null) ?? null,
    stripe_charges_enabled: Boolean(data.stripe_charges_enabled),
    stripe_transfers_capability_active: Boolean(
      data.stripe_transfers_capability_active,
    ),
    stripe_payouts_enabled: Boolean(data.stripe_payouts_enabled),
    stripe_details_submitted: Boolean(data.stripe_details_submitted),
    whatsapp_phone_e164: (data.whatsapp_phone_e164 as string | null) ?? null,
    storefront_accent_color:
      (data.storefront_accent_color as string | null) ?? null,
    logo_url: (data.logo_url as string | null) ?? null,
    banner_url: (data.banner_url as string | null) ?? null,
    stripe_customer_id: (data.stripe_customer_id as string | null) ?? null,
    stripe_subscription_id:
      (data.stripe_subscription_id as string | null) ?? null,
    stripe_subscription_status:
      (data.stripe_subscription_status as string | null) ?? null,
    trial_ends_at: (data.trial_ends_at as string | null) ?? null,
    billingNotice:
      billing === "success"
        ? "Trial started — Stripe will confirm your subscription shortly."
        : billing === "cancelled"
          ? "Checkout was cancelled. You can start the trial again whenever you’re ready."
          : null,
    billingCopy: await (async () => {
      let pricingSummary: string | null = null;
      let monthlyFeePence: number | null = null;
      let orderFeeDuringTrial: boolean | null = null;
      let trialDays: number | null = null;
      try {
        const pricing = await getActivePricing();
        pricingSummary = pricingPlanSummary(pricing);
        monthlyFeePence = pricing.monthlyFeePence;
        orderFeeDuringTrial = pricing.chargeOrderFeeDuringTrial;
        trialDays = pricing.trialDays;
      } catch {
        // Fall back to defaults inside sellerBillingStatus.
      }
      return sellerBillingStatus({
        customerId: (data.stripe_customer_id as string | null) ?? null,
        status: (data.stripe_subscription_status as string | null) ?? null,
        trialEndsAt: (data.trial_ends_at as string | null) ?? null,
        pricingSummary,
        monthlyFeePence,
        orderFeeDuringTrial,
        trialDays,
      });
    })(),
  };

  let collectLookup = await supabase
    .from("businesses")
    .select(
      "collect_address, collect_hours, collect_instructions, collect_flexible",
    )
    .eq("id", businessId)
    .maybeSingle();
  if (
    collectLookup.error &&
    isMissingColumnError(collectLookup.error.message, "collect_flexible")
  ) {
    collectLookup = await supabase
      .from("businesses")
      .select("collect_address, collect_hours, collect_instructions")
      .eq("id", businessId)
      .maybeSingle();
  }
  if (!collectLookup.error && collectLookup.data) {
    business.collect_address =
      (collectLookup.data.collect_address as string | null) ?? null;
    business.collect_hours =
      (collectLookup.data.collect_hours as string | null) ?? null;
    business.collect_instructions =
      (collectLookup.data.collect_instructions as string | null) ?? null;
    business.collect_flexible =
      (collectLookup.data as { collect_flexible?: unknown }).collect_flexible ===
      true;
  } else if (
    collectLookup.error &&
    !isMissingColumnError(collectLookup.error.message, "collect_address")
  ) {
    console.error("[settings] collect details lookup failed", {
      error: collectLookup.error.message,
    });
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="tf-page-heading">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Your business details, payment status, and WhatsApp connection.
        </p>
      </div>
      <BookingsToggle
        businessId={businessId}
        enabled={isBookingsEnabled((data as { feature_flags?: unknown }).feature_flags)}
        label={bookingsCopy(sellerLang).enableBookings}
        hint={bookingsCopy(sellerLang).enableHint}
      />
      <EventsToggle
        businessId={businessId}
        enabled={isEventsEnabled((data as { feature_flags?: unknown }).feature_flags)}
        label={eventsCopy(sellerLang).enableEvents}
        hint={eventsCopy(sellerLang).enableHint}
      />
      <SettingsForm
        business={business}
        missingWeightCount={missingWeightCount}
        lang={sellerLang ?? "en"}
      />
      <YourDataSection
        shopName={data.name as string}
        closedAt={(data.closed_at as string | null) ?? null}
        purgeAfter={(data.purge_after as string | null) ?? null}
      />
    </div>
  );
}
