"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import {
  parseAccentHex,
  resolveStorefrontAccent,
  STOREFRONT_ACCENT_PRESETS,
  accentForeground,
  TRADEFLOW_STOREFRONT_ACCENT,
} from "@/lib/brand/accent";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ImageUpload } from "@/components/upload/image-upload";
import {
  poundsToPence,
  penceToPoundsInput,
} from "@/lib/orders/display";
import {
  DEFAULT_RETURN_WINDOW_DAYS,
  RETURN_WINDOW_BELOW_STATUTORY_WARNING,
} from "@/lib/orders/return-window";
import { BUSINESS_BRANDING_BUCKET } from "@/lib/storage/upload";
import { createClient } from "@/lib/supabase/client";
import type { FaqItem } from "@/lib/knowledge/types";
import { normaliseShopKnowledge } from "@/lib/knowledge/validate";
import {
  stripePaymentsStatus,
  whatsappConnectionStatus,
} from "@/lib/settings/status";
import { validateDispatchDays } from "@/lib/orders/delivery-estimate";
import {
  COLLECT_DETAIL_MAX,
  collectDetailsNeedPlaceNote,
  normaliseCollectDetail,
} from "@/lib/orders/collect-details";
import { t } from "@/lib/i18n";

const AI_TONES = ["friendly", "professional", "concise", "warm"] as const;

const SHOP_LINK_OPTIONS = [
  {
    value: "off" as const,
    labelEn: "Off",
    labelFr: "Désactivé",
  },
  {
    value: "ask" as const,
    labelEn: "When customers ask",
    labelFr: "Quand les clients demandent",
  },
  {
    value: "ask_and_suggest" as const,
    labelEn: "When customers ask and when it helps",
    labelFr: "Quand les clients demandent et quand cela aide",
  },
];

const JUMP_LINKS = [
  { href: "#storefront", label: "Storefront" },
  { href: "#delivery", label: "Delivery" },
  { href: "#business-details", label: "Business details" },
  { href: "#ai-and-messages", label: "AI and messages" },
  { href: "#returns-and-stock", label: "Returns and stock" },
  { href: "#payments", label: "Payments" },
  { href: "#billing", label: "Billing" },
  { href: "#whatsapp", label: "WhatsApp" },
  { href: "#your-data", label: "Your data" },
] as const;

export type SettingsFormValues = {
  id: string;
  storefrontUrl: string;
  name: string;
  dispatch_address_line1: string | null;
  dispatch_city: string | null;
  dispatch_postcode: string | null;
  returns_policy_text: string | null;
  return_window_days: number;
  ai_tone: string;
  shop_faq: FaqItem[];
  delivery_info: string | null;
  delivery_collect_enabled: boolean;
  collect_address: string | null;
  collect_hours: string | null;
  collect_instructions: string | null;
  collect_flexible: boolean;
  delivery_standard_enabled: boolean;
  delivery_free_threshold_pence: number | null;
  dispatch_days: number[];
  dispatch_cutoff_hour: number;
  dispatch_handling_days: number;
  next_day_enabled: boolean;
  auto_labels_enabled: boolean;
  default_low_stock_threshold: number;
  stripe_connected_account_id: string | null;
  stripe_charges_enabled: boolean;
  stripe_payouts_enabled: boolean;
  stripe_details_submitted: boolean;
  stripe_transfers_capability_active?: boolean;
  whatsapp_phone_e164: string | null;
  storefront_accent_color: string | null;
  /** off | ask | ask_and_suggest */
  shop_link_in_chats: "off" | "ask" | "ask_and_suggest";
  logo_url: string | null;
  banner_url: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  stripe_subscription_status: string | null;
  trial_ends_at: string | null;
  billingNotice: string | null;
  billingCopy: {
    headline: string;
    detail: string;
    action: "start_trial" | "manage" | "none";
  };
};

function parseThreshold(value: string, fallback: number) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

function SettingsSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="scroll-mt-28 space-y-4 rounded-xl border bg-muted/20 p-4"
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function SettingsForm({
  business,
  missingWeightCount = 0,
  lang = "en",
}: {
  business: SettingsFormValues;
  missingWeightCount?: number;
  lang?: string;
}) {
  const router = useRouter();
  const [name, setName] = useState(business.name);
  const [line1, setLine1] = useState(business.dispatch_address_line1 ?? "");
  const [city, setCity] = useState(business.dispatch_city ?? "");
  const [postcode, setPostcode] = useState(business.dispatch_postcode ?? "");
  const [returnsPolicy, setReturnsPolicy] = useState(
    business.returns_policy_text ?? "",
  );
  const [returnWindowDays, setReturnWindowDays] = useState(
    String(business.return_window_days ?? DEFAULT_RETURN_WINDOW_DAYS),
  );
  const [aiTone, setAiTone] = useState(business.ai_tone || "friendly");
  const [shopLinkInChats, setShopLinkInChats] = useState<
    "off" | "ask" | "ask_and_suggest"
  >(business.shop_link_in_chats ?? "ask_and_suggest");
  const [deliveryInfo, setDeliveryInfo] = useState(
    business.delivery_info ?? "",
  );
  const [collectEnabled, setCollectEnabled] = useState(
    business.delivery_collect_enabled !== false,
  );
  const [collectAddress, setCollectAddress] = useState(
    business.collect_address ?? "",
  );
  const [collectHours, setCollectHours] = useState(business.collect_hours ?? "");
  const [collectInstructions, setCollectInstructions] = useState(
    business.collect_instructions ?? "",
  );
  const [collectFlexible, setCollectFlexible] = useState(
    business.collect_flexible === true,
  );
  const [deliveryEnabled, setDeliveryEnabled] = useState(
    business.delivery_standard_enabled !== false,
  );
  const [freeThreshold, setFreeThreshold] = useState(
    business.delivery_free_threshold_pence === null ||
      business.delivery_free_threshold_pence === undefined
      ? ""
      : penceToPoundsInput(business.delivery_free_threshold_pence),
  );
  const [dispatchDays, setDispatchDays] = useState<number[]>(
    business.dispatch_days?.length ? business.dispatch_days : [1, 2, 3, 4, 5],
  );
  const [cutoffHour, setCutoffHour] = useState(
    String(
      business.dispatch_cutoff_hour >= 8 && business.dispatch_cutoff_hour <= 20
        ? business.dispatch_cutoff_hour
        : 15,
    ),
  );
  const [handlingDays, setHandlingDays] = useState(
    String(
      business.dispatch_handling_days >= 0 &&
        business.dispatch_handling_days <= 2
        ? business.dispatch_handling_days
        : 0,
    ),
  );
  const [nextDayEnabled, setNextDayEnabled] = useState(
    business.next_day_enabled === true,
  );
  const [autoLabelsEnabled, setAutoLabelsEnabled] = useState(
    business.auto_labels_enabled !== false,
  );
  const [shopFaq, setShopFaq] = useState<FaqItem[]>(business.shop_faq ?? []);
  const [lowStock, setLowStock] = useState(
    String(business.default_low_stock_threshold ?? 5),
  );
  const [accent, setAccent] = useState<string>(
    parseAccentHex(business.storefront_accent_color) ?? "",
  );
  const [logoUrl, setLogoUrl] = useState<string | null>(business.logo_url);
  const [bannerUrl, setBannerUrl] = useState<string | null>(business.banner_url);
  const [logoUploading, setLogoUploading] = useState(false);
  const [bannerUploading, setBannerUploading] = useState(false);
  const [pending, setPending] = useState(false);
  const [billingPending, setBillingPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(
    business.billingNotice,
  );

  const returnsEmpty = returnsPolicy.trim().length === 0;
  const parsedWindowDays = Number.parseInt(returnWindowDays, 10);
  const windowBelowStatutory =
    Number.isFinite(parsedWindowDays) && parsedWindowDays < 14;
  const toneOptions = AI_TONES.includes(aiTone as (typeof AI_TONES)[number])
    ? AI_TONES
    : ([aiTone, ...AI_TONES] as string[]);

  const stripe = stripePaymentsStatus({
    connectedAccountId: business.stripe_connected_account_id,
    chargesEnabled: business.stripe_charges_enabled,
    payoutsEnabled: business.stripe_payouts_enabled,
    detailsSubmitted: business.stripe_details_submitted,
  });
  const whatsapp = whatsappConnectionStatus(business.whatsapp_phone_e164);
  const brandingUploading = logoUploading || bannerUploading;
  const paymentsConnected = Boolean(business.stripe_connected_account_id);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Business name is required.");
      return;
    }

    const shopNorm = normaliseShopKnowledge({
      shop_faq: shopFaq,
      delivery_info: deliveryInfo,
    });
    if (!shopNorm.ok) {
      setError(shopNorm.error);
      return;
    }

    const freeThresholdTrimmed = freeThreshold.trim();
    let freeThresholdPence: number | null = null;
    if (freeThresholdTrimmed !== "") {
      const parsed = poundsToPence(freeThresholdTrimmed);
      if (parsed === null) {
        setError(
          "Free delivery threshold must be a number, or left empty for no free delivery.",
        );
        return;
      }
      if (parsed < 0) {
        setError("Free delivery threshold cannot be negative.");
        return;
      }
      freeThresholdPence = parsed;
    }

    const daysError = validateDispatchDays(dispatchDays);
    if (daysError) {
      setError(daysError);
      return;
    }
    const parsedCutoff = Number.parseInt(cutoffHour, 10);
    const parsedHandling = Number.parseInt(handlingDays, 10);

    setPending(true);
    const supabase = createClient();
    try {
      const { data, error: updateError } = await supabase
        .from("businesses")
        .update({
          name: trimmedName,
          dispatch_address_line1: line1.trim() || null,
          dispatch_city: city.trim() || null,
          dispatch_postcode: postcode.trim() || null,
          returns_policy_text: returnsPolicy.trim() || null,
          return_window_days: Number.isFinite(Number.parseInt(returnWindowDays, 10))
            ? Math.trunc(Number.parseInt(returnWindowDays, 10))
            : (business.return_window_days ?? DEFAULT_RETURN_WINDOW_DAYS),
          ai_tone: aiTone.trim() || "friendly",
          shop_link_in_chats: shopLinkInChats,
          shop_faq: shopNorm.value.shop_faq,
          delivery_info: shopNorm.value.delivery_info,
          delivery_collect_enabled: collectEnabled,
          collect_address: normaliseCollectDetail(collectAddress),
          collect_hours: normaliseCollectDetail(collectHours),
          collect_instructions: normaliseCollectDetail(collectInstructions),
          collect_flexible: collectFlexible,
          delivery_standard_enabled: deliveryEnabled,
          delivery_free_threshold_pence: freeThresholdPence,
          dispatch_days: [...dispatchDays].sort((a, b) => a - b),
          dispatch_cutoff_hour:
            Number.isInteger(parsedCutoff) &&
            parsedCutoff >= 8 &&
            parsedCutoff <= 20
              ? parsedCutoff
              : 15,
          dispatch_handling_days:
            Number.isInteger(parsedHandling) &&
            parsedHandling >= 0 &&
            parsedHandling <= 2
              ? parsedHandling
              : 0,
          next_day_enabled: nextDayEnabled,
          auto_labels_enabled: autoLabelsEnabled,
          default_low_stock_threshold: parseThreshold(
            lowStock,
            business.default_low_stock_threshold ?? 5,
          ),
          storefront_accent_color: parseAccentHex(accent),
          logo_url: logoUrl?.trim() || null,
          banner_url: bannerUrl?.trim() || null,
        })
        .eq("id", business.id)
        .select("id")
        .maybeSingle();

      if (
        updateError &&
        /collect_address|collect_hours|collect_instructions|collect_flexible/i.test(
          updateError.message,
        )
      ) {
        const retryCollect = await supabase
          .from("businesses")
          .update({
            name: trimmedName,
            dispatch_address_line1: line1.trim() || null,
            dispatch_city: city.trim() || null,
            dispatch_postcode: postcode.trim() || null,
            returns_policy_text: returnsPolicy.trim() || null,
            return_window_days: Number.isFinite(
              Number.parseInt(returnWindowDays, 10),
            )
              ? Math.trunc(Number.parseInt(returnWindowDays, 10))
              : (business.return_window_days ?? DEFAULT_RETURN_WINDOW_DAYS),
            ai_tone: aiTone.trim() || "friendly",
            shop_link_in_chats: shopLinkInChats,
            shop_faq: shopNorm.value.shop_faq,
            delivery_info: shopNorm.value.delivery_info,
            delivery_collect_enabled: collectEnabled,
            delivery_standard_enabled: deliveryEnabled,
            delivery_free_threshold_pence: freeThresholdPence,
            dispatch_days: [...dispatchDays].sort((a, b) => a - b),
            dispatch_cutoff_hour:
              Number.isInteger(parsedCutoff) &&
              parsedCutoff >= 8 &&
              parsedCutoff <= 20
                ? parsedCutoff
                : 15,
            dispatch_handling_days:
              Number.isInteger(parsedHandling) &&
              parsedHandling >= 0 &&
              parsedHandling <= 2
                ? parsedHandling
                : 0,
            next_day_enabled: nextDayEnabled,
            auto_labels_enabled: autoLabelsEnabled,
            default_low_stock_threshold: parseThreshold(
              lowStock,
              business.default_low_stock_threshold ?? 5,
            ),
            storefront_accent_color: parseAccentHex(accent),
            logo_url: logoUrl?.trim() || null,
            banner_url: bannerUrl?.trim() || null,
          })
          .eq("id", business.id)
          .select("id")
          .maybeSingle();
        if (retryCollect.error) throw new Error(retryCollect.error.message);
        if (!retryCollect.data) throw new Error("Couldn't save settings.");
        setSuccess("Settings saved.");
        router.refresh();
        return;
      }
      if (
        updateError &&
        /auto_labels_enabled/i.test(updateError.message)
      ) {
        const retryAuto = await supabase
          .from("businesses")
          .update({
            name: trimmedName,
            dispatch_address_line1: line1.trim() || null,
            dispatch_city: city.trim() || null,
            dispatch_postcode: postcode.trim() || null,
            returns_policy_text: returnsPolicy.trim() || null,
            return_window_days: Number.isFinite(
              Number.parseInt(returnWindowDays, 10),
            )
              ? Math.trunc(Number.parseInt(returnWindowDays, 10))
              : (business.return_window_days ?? DEFAULT_RETURN_WINDOW_DAYS),
            ai_tone: aiTone.trim() || "friendly",
            shop_link_in_chats: shopLinkInChats,
            shop_faq: shopNorm.value.shop_faq,
            delivery_info: shopNorm.value.delivery_info,
            delivery_collect_enabled: collectEnabled,
            delivery_standard_enabled: deliveryEnabled,
            delivery_free_threshold_pence: freeThresholdPence,
            dispatch_days: [...dispatchDays].sort((a, b) => a - b),
            dispatch_cutoff_hour:
              Number.isInteger(parsedCutoff) &&
              parsedCutoff >= 8 &&
              parsedCutoff <= 20
                ? parsedCutoff
                : 15,
            dispatch_handling_days:
              Number.isInteger(parsedHandling) &&
              parsedHandling >= 0 &&
              parsedHandling <= 2
                ? parsedHandling
                : 0,
            next_day_enabled: nextDayEnabled,
            default_low_stock_threshold: parseThreshold(
              lowStock,
              business.default_low_stock_threshold ?? 5,
            ),
            storefront_accent_color: parseAccentHex(accent),
            logo_url: logoUrl?.trim() || null,
            banner_url: bannerUrl?.trim() || null,
          })
          .eq("id", business.id)
          .select("id")
          .maybeSingle();
        if (retryAuto.error) throw new Error(retryAuto.error.message);
        if (!retryAuto.data) throw new Error("Couldn't save settings.");
        setSuccess("Settings saved.");
        router.refresh();
        return;
      }
      if (
        updateError &&
        /next_day_enabled/i.test(updateError.message)
      ) {
        const retryNext = await supabase
          .from("businesses")
          .update({
            name: trimmedName,
            dispatch_address_line1: line1.trim() || null,
            dispatch_city: city.trim() || null,
            dispatch_postcode: postcode.trim() || null,
            returns_policy_text: returnsPolicy.trim() || null,
            return_window_days: Number.isFinite(
              Number.parseInt(returnWindowDays, 10),
            )
              ? Math.trunc(Number.parseInt(returnWindowDays, 10))
              : (business.return_window_days ?? DEFAULT_RETURN_WINDOW_DAYS),
            ai_tone: aiTone.trim() || "friendly",
            shop_link_in_chats: shopLinkInChats,
            shop_faq: shopNorm.value.shop_faq,
            delivery_info: shopNorm.value.delivery_info,
            delivery_collect_enabled: collectEnabled,
            delivery_standard_enabled: deliveryEnabled,
            delivery_free_threshold_pence: freeThresholdPence,
            dispatch_days: [...dispatchDays].sort((a, b) => a - b),
            dispatch_cutoff_hour:
              Number.isInteger(parsedCutoff) &&
              parsedCutoff >= 8 &&
              parsedCutoff <= 20
                ? parsedCutoff
                : 15,
            dispatch_handling_days:
              Number.isInteger(parsedHandling) &&
              parsedHandling >= 0 &&
              parsedHandling <= 2
                ? parsedHandling
                : 0,
            default_low_stock_threshold: parseThreshold(
              lowStock,
              business.default_low_stock_threshold ?? 5,
            ),
            storefront_accent_color: parseAccentHex(accent),
            logo_url: logoUrl?.trim() || null,
            banner_url: bannerUrl?.trim() || null,
          })
          .eq("id", business.id)
          .select("id")
          .maybeSingle();
        if (retryNext.error) throw new Error(retryNext.error.message);
        if (!retryNext.data) throw new Error("Couldn't save settings.");
        setSuccess("Settings saved.");
        router.refresh();
        return;
      }
      if (
        updateError &&
        /dispatch_days|dispatch_cutoff_hour|dispatch_handling_days/i.test(
          updateError.message,
        )
      ) {
        const retry = await supabase
          .from("businesses")
          .update({
            name: trimmedName,
            dispatch_address_line1: line1.trim() || null,
            dispatch_city: city.trim() || null,
            dispatch_postcode: postcode.trim() || null,
            returns_policy_text: returnsPolicy.trim() || null,
            return_window_days: Number.isFinite(
              Number.parseInt(returnWindowDays, 10),
            )
              ? Math.trunc(Number.parseInt(returnWindowDays, 10))
              : (business.return_window_days ?? DEFAULT_RETURN_WINDOW_DAYS),
            ai_tone: aiTone.trim() || "friendly",
            shop_link_in_chats: shopLinkInChats,
            shop_faq: shopNorm.value.shop_faq,
            delivery_info: shopNorm.value.delivery_info,
            delivery_collect_enabled: collectEnabled,
            delivery_standard_enabled: deliveryEnabled,
            delivery_free_threshold_pence: freeThresholdPence,
            default_low_stock_threshold: parseThreshold(
              lowStock,
              business.default_low_stock_threshold ?? 5,
            ),
            storefront_accent_color: parseAccentHex(accent),
            logo_url: logoUrl?.trim() || null,
            banner_url: bannerUrl?.trim() || null,
          })
          .eq("id", business.id)
          .select("id")
          .maybeSingle();
        if (retry.error) throw new Error(retry.error.message);
        if (!retry.data) throw new Error("Couldn't save settings.");
        setSuccess("Settings saved.");
        router.refresh();
        return;
      }
      if (updateError) throw new Error(updateError.message);
      if (!data) throw new Error("Couldn't save settings.");
      setSuccess("Settings saved.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  async function openStripeConnect() {
    setError(null);
    setSuccess(null);
    setBillingPending(true);
    try {
      const response = await fetch("/api/onboarding/stripe-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "dashboard" }),
      });
      const result = await response.json();
      if (!response.ok || !result.url) {
        throw new Error(result.error ?? "Could not start Stripe setup.");
      }
      window.location.href = result.url;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBillingPending(false);
    }
  }

  async function openBilling(kind: "trial" | "portal") {
    setError(null);
    setSuccess(null);
    setBillingPending(true);
    try {
      const path =
        kind === "portal"
          ? "/api/dashboard/billing-portal"
          : "/api/onboarding/billing-checkout";
      const response = await fetch(path, { method: "POST" });
      const result = await response.json();
      if (!response.ok || !result.url) {
        throw new Error(result.error ?? "Could not open billing.");
      }
      window.location.href = result.url;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBillingPending(false);
    }
  }

  return (
    <div className="space-y-6 pb-24">
      <nav
        aria-label="Settings sections"
        className="flex flex-wrap gap-2 rounded-xl border bg-muted/20 px-3 py-2"
        data-tf-settings-jump
      >
        {JUMP_LINKS.map((link) => (
          <a
            key={link.href}
            href={link.href}
            className="rounded-full px-2.5 py-1 text-xs font-medium text-[var(--copalla-teal)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
          >
            {link.label}
          </a>
        ))}
      </nav>

      <form onSubmit={handleSubmit} className="space-y-6">
        <SettingsSection id="storefront" title="Storefront">
          <p className="text-sm text-muted-foreground">
            Share this link so buyers can browse your catalog and order on
            WhatsApp. No login required.
          </p>
          <a
            href={business.storefrontUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block break-all text-sm text-foreground underline-offset-4 hover:underline"
          >
            {business.storefrontUrl}
          </a>
          <AccentPicker value={accent} onChange={setAccent} disabled={pending} />
          <ImageUpload
            label="Logo"
            hint="Shown in the storefront header. JPEG, PNG, WebP, or GIF. Maximum 5 MB."
            value={logoUrl}
            onChange={setLogoUrl}
            businessId={business.id}
            bucket={BUSINESS_BRANDING_BUCKET}
            prefix="logo"
            previewClassName="size-28"
            disabled={pending}
            onUploadingChange={setLogoUploading}
          />
          <ImageUpload
            label="Banner"
            hint="Shown at the top of your storefront. JPEG, PNG, WebP, or GIF. Maximum 5 MB."
            value={bannerUrl}
            onChange={setBannerUrl}
            businessId={business.id}
            bucket={BUSINESS_BRANDING_BUCKET}
            prefix="banner"
            previewClassName="aspect-[3/1] w-full max-w-lg"
            disabled={pending}
            onUploadingChange={setBannerUploading}
          />
        </SettingsSection>

        <SettingsSection id="delivery" title="Delivery">
          {missingWeightCount > 0 ? (
            <p className="text-sm text-[var(--tf-text-secondary)]">
              {t("product.default_weights", lang, { n: missingWeightCount })}
            </p>
          ) : null}
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 rounded border-[var(--tf-border)]"
              checked={collectEnabled}
              onChange={(event) => setCollectEnabled(event.target.checked)}
              disabled={pending}
            />
            <span>
              <span className="font-medium text-[var(--tf-text-primary)]">
                Allow collection in person
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Buyers can choose collect at checkout for £0.
              </span>
            </span>
          </label>
          {collectEnabled ? (
            <div className="space-y-3 rounded-lg border border-[var(--tf-border)] p-3">
              <div className="space-y-1">
                <Label htmlFor="collect-address">
                  {t("collect.address_label", "en")} /{" "}
                  {t("collect.address_label", "fr")}
                </Label>
                <Input
                  id="collect-address"
                  value={collectAddress}
                  onChange={(event) => setCollectAddress(event.target.value)}
                  maxLength={COLLECT_DETAIL_MAX}
                  disabled={pending}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="collect-hours">
                  {t("collect.hours_label", "en")} / {t("collect.hours_label", "fr")}
                </Label>
                <Input
                  id="collect-hours"
                  value={collectHours}
                  onChange={(event) => setCollectHours(event.target.value)}
                  maxLength={COLLECT_DETAIL_MAX}
                  placeholder="Mon-Fri 9am-5pm, Sat 10am-1pm"
                  disabled={pending}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="collect-instructions">
                  {t("collect.instructions_label", "en")} /{" "}
                  {t("collect.instructions_label", "fr")}
                </Label>
                <Input
                  id="collect-instructions"
                  value={collectInstructions}
                  onChange={(event) =>
                    setCollectInstructions(event.target.value)
                  }
                  maxLength={COLLECT_DETAIL_MAX}
                  placeholder="Ring the bell, parcels are on the porch"
                  disabled={pending}
                />
              </div>
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4 rounded border-[var(--tf-border)]"
                  checked={collectFlexible}
                  onChange={(event) => setCollectFlexible(event.target.checked)}
                  disabled={pending}
                  data-tf-collect-flexible
                />
                <span>
                  <span className="font-medium text-[var(--tf-text-primary)]">
                    {t("collect.flexible", "en")} / {t("collect.flexible", "fr")}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t("collect.flexible_help", "en")} /{" "}
                    {t("collect.flexible_help", "fr")}
                  </span>
                </span>
              </label>
              {collectDetailsNeedPlaceNote(collectEnabled, {
                address: normaliseCollectDetail(collectAddress),
                hours: normaliseCollectDetail(collectHours),
                instructions: normaliseCollectDetail(collectInstructions),
              }) ? (
                <p className="rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-xs text-tradeflow-status-warning-text">
                  {t("collect.missing_place", "en")} /{" "}
                  {t("collect.missing_place", "fr")}
                </p>
              ) : null}
            </div>
          ) : null}
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 rounded border-[var(--tf-border)]"
              checked={deliveryEnabled}
              onChange={(event) => setDeliveryEnabled(event.target.checked)}
              disabled={pending}
            />
            <span>
              <span className="font-medium text-[var(--tf-text-primary)]">
                Offer delivery
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Buyers can choose delivery at checkout.
              </span>
            </span>
          </label>
          <p className="rounded-lg border border-dashed border-[var(--tf-border)] bg-muted/30 px-3 py-2 text-sm text-[var(--tf-text-secondary)]">
            Delivery prices are set by Jelillow based on package size.
            <span className="mt-1 block text-xs text-muted-foreground">
              Les prix de livraison sont fixés par Jelillow selon la taille du
              colis.
            </span>
          </p>
          <div className="space-y-1">
            <Label htmlFor="free-delivery-threshold">
              Free delivery when the order is over £
            </Label>
            <Input
              id="free-delivery-threshold"
              inputMode="decimal"
              value={freeThreshold}
              onChange={(event) => setFreeThreshold(event.target.value)}
              disabled={pending || !deliveryEnabled}
              placeholder=""
            />
            <p className="text-xs text-muted-foreground">
              Leave empty for no free delivery. Enter 0 for always free.
            </p>
          </div>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 rounded border-[var(--tf-border)]"
              checked={nextDayEnabled}
              onChange={(event) => setNextDayEnabled(event.target.checked)}
              disabled={pending || !deliveryEnabled}
            />
            <span>
              <span className="font-medium text-[var(--tf-text-primary)]">
                Offer Next day delivery / Proposer la livraison le jour ouvré
                suivant
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Buyers pay the Next day price. Make sure you can send parcels
                by your daily cut-off.
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Les acheteurs paient le tarif Jour ouvré suivant. Assurez-vous
                de pouvoir envoyer les colis avant votre heure limite
                quotidienne.
              </span>
            </span>
          </label>
          <div className="space-y-2">
            <Label>Days I send parcels</Label>
            <p className="text-xs text-muted-foreground">
              Jours où j&apos;envoie les colis
            </p>
            <div className="flex flex-wrap gap-3">
              {(
                [
                  [1, "Mon"],
                  [2, "Tue"],
                  [3, "Wed"],
                  [4, "Thu"],
                  [5, "Fri"],
                  [6, "Sat"],
                  [7, "Sun"],
                ] as const
              ).map(([day, label]) => (
                <label key={day} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 rounded border-[var(--tf-border)]"
                    checked={dispatchDays.includes(day)}
                    disabled={pending}
                    onChange={(event) => {
                      setDispatchDays((current) =>
                        event.target.checked
                          ? [...current, day]
                          : current.filter((value) => value !== day),
                      );
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="dispatch-cutoff-hour">Daily cut-off</Label>
            <p className="text-xs text-muted-foreground">Heure limite quotidienne</p>
            <select
              id="dispatch-cutoff-hour"
              value={cutoffHour}
              onChange={(event) => setCutoffHour(event.target.value)}
              disabled={pending}
              className="flex h-9 w-full max-w-xs rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {Array.from({ length: 13 }, (_, index) => {
                const hour = index + 8;
                const label = `${String(hour).padStart(2, "0")}:00`;
                return (
                  <option key={hour} value={String(hour)}>
                    {label}
                  </option>
                );
              })}
            </select>
            <p className="text-xs text-muted-foreground">
              Orders paid after this go out the next dispatch day
            </p>
            <p className="text-xs text-muted-foreground">
              Les commandes payées après cette heure partent le prochain jour
              d&apos;envoi
            </p>
          </div>
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 rounded border-[var(--tf-border)]"
              checked={autoLabelsEnabled}
              onChange={(event) => setAutoLabelsEnabled(event.target.checked)}
              disabled={pending}
            />
            <span>
              <span className="font-medium text-[var(--tf-text-primary)]">
                Buy labels automatically at my daily cut-off
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Acheter les étiquettes automatiquement à mon heure limite
                quotidienne
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Only for orders you have marked packed. You can still buy labels
                yourself any time.
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Uniquement pour les commandes que vous avez marquées emballées.
                Vous pouvez toujours acheter les étiquettes vous-même.
              </span>
            </span>
          </label>
          <div className="space-y-1">
            <Label htmlFor="dispatch-handling-days">Packing time</Label>
            <p className="text-xs text-muted-foreground">Délai d&apos;emballage</p>
            <select
              id="dispatch-handling-days"
              value={handlingDays}
              onChange={(event) => setHandlingDays(event.target.value)}
              disabled={pending}
              className="flex h-9 w-full max-w-xs rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="0">Same day / Le jour même</option>
              <option value="1">Next dispatch day / Jour d&apos;envoi suivant</option>
              <option value="2">Two dispatch days / Deux jours d&apos;envoi</option>
            </select>
          </div>
        </SettingsSection>

        <SettingsSection id="business-details" title="Business details">
          <div className="space-y-1">
            <Label htmlFor="business-name">Business name</Label>
            <Input
              id="business-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              disabled={pending}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="dispatch-line1">Dispatch address</Label>
            <Input
              id="dispatch-line1"
              value={line1}
              onChange={(event) => setLine1(event.target.value)}
              placeholder="Address line 1"
              disabled={pending}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="dispatch-city">City</Label>
              <Input
                id="dispatch-city"
                value={city}
                onChange={(event) => setCity(event.target.value)}
                disabled={pending}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dispatch-postcode">Postcode</Label>
              <Input
                id="dispatch-postcode"
                value={postcode}
                onChange={(event) => setPostcode(event.target.value)}
                disabled={pending}
              />
            </div>
          </div>
        </SettingsSection>

        <SettingsSection id="ai-and-messages" title="AI and messages">
          <div className="space-y-1">
            <Label htmlFor="ai-tone">AI tone</Label>
            <select
              id="ai-tone"
              value={aiTone}
              onChange={(event) => setAiTone(event.target.value)}
              disabled={pending}
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {toneOptions.map((tone) => (
                <option key={tone} value={tone}>
                  {tone.charAt(0).toUpperCase() + tone.slice(1)}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Used when answering buyer questions over WhatsApp.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="shop-link-in-chats">
              Shop link in chats / Lien boutique dans les chats
            </Label>
            <select
              id="shop-link-in-chats"
              value={shopLinkInChats}
              onChange={(event) =>
                setShopLinkInChats(
                  event.target.value as "off" | "ask" | "ask_and_suggest",
                )
              }
              disabled={pending}
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {SHOP_LINK_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.labelEn} / {option.labelFr}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Controls when WhatsApp replies include your shop or product link.
              / Définit quand les réponses WhatsApp incluent le lien de votre
              boutique ou d&apos;un produit.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="delivery-info">Delivery information</Label>
            <p className="text-xs text-muted-foreground">
              Shown on your storefront and used when the AI answers delivery
              questions (max 1000 characters).
            </p>
            <textarea
              id="delivery-info"
              value={deliveryInfo}
              onChange={(event) => setDeliveryInfo(event.target.value)}
              disabled={pending}
              rows={3}
              maxLength={1000}
              className="flex w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none"
            />
          </div>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <Label>Shop FAQ</Label>
                <p className="text-xs text-muted-foreground">
                  Up to 20 question/answer pairs for the whole shop.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pending || shopFaq.length >= 20}
                onClick={() =>
                  setShopFaq((current) => [
                    ...current,
                    { question: "", answer: "" },
                  ])
                }
              >
                Add FAQ
              </Button>
            </div>
            {shopFaq.map((faq, index) => (
              <div key={index} className="space-y-2 rounded-md border p-3">
                <Input
                  placeholder="Question"
                  value={faq.question}
                  maxLength={500}
                  disabled={pending}
                  onChange={(event) => {
                    const next = [...shopFaq];
                    next[index] = {
                      ...next[index]!,
                      question: event.target.value,
                    };
                    setShopFaq(next);
                  }}
                />
                <textarea
                  placeholder="Answer"
                  value={faq.answer}
                  maxLength={500}
                  disabled={pending}
                  rows={2}
                  className="flex w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
                  onChange={(event) => {
                    const next = [...shopFaq];
                    next[index] = {
                      ...next[index]!,
                      answer: event.target.value,
                    };
                    setShopFaq(next);
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() =>
                    setShopFaq((current) =>
                      current.filter((_, i) => i !== index),
                    )
                  }
                >
                  Remove
                </Button>
              </div>
            ))}
          </div>
        </SettingsSection>

        <SettingsSection id="returns-and-stock" title="Returns and stock">
          <div className="space-y-1">
            <Label htmlFor="returns-policy">Returns policy</Label>
            <textarea
              id="returns-policy"
              value={returnsPolicy}
              onChange={(event) => setReturnsPolicy(event.target.value)}
              disabled={pending}
              rows={4}
              className="flex w-full rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            />
            {returnsEmpty && (
              <p className="text-xs text-tradeflow-status-warning-text">
                If this is empty, WhatsApp questions about returns cannot be
                answered automatically and will be passed to you instead.
              </p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="return-window-days">Return window (days)</Label>
            <Input
              id="return-window-days"
              type="number"
              step="1"
              value={returnWindowDays}
              onChange={(event) => setReturnWindowDays(event.target.value)}
              disabled={pending}
            />
            <p className="text-xs text-muted-foreground">
              Used to auto-approve &quot;changed mind&quot; returns. The policy
              text above is what buyers read; this number is what the system
              uses.
            </p>
            {windowBelowStatutory ? (
              <p className="text-xs text-tradeflow-status-warning-text">
                {RETURN_WINDOW_BELOW_STATUTORY_WARNING}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor="low-stock">Default low-stock threshold</Label>
            <Input
              id="low-stock"
              type="number"
              min="0"
              step="1"
              value={lowStock}
              onChange={(event) => setLowStock(event.target.value)}
              disabled={pending}
            />
            <p className="text-xs text-muted-foreground">
              Starting value for new product variants. Existing variants keep
              their own threshold.
            </p>
          </div>
        </SettingsSection>

        {error && (
          <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        {success && !error && (
          <p className="rounded-lg border border-tradeflow-status-success-border bg-tradeflow-status-success px-3 py-2 text-sm text-tradeflow-status-success-text">
            {success}
          </p>
        )}

        <div
          className="sticky bottom-0 z-20 -mx-1 border-t border-[var(--tf-border)] bg-[color-mix(in_srgb,var(--tf-bg-page)_92%,transparent)] px-1 py-3 backdrop-blur-sm"
          data-tf-settings-sticky-save
        >
          <Button
            type="submit"
            className="w-full sm:w-auto"
            disabled={pending || brandingUploading}
          >
            {pending ? "Saving…" : "Save settings"}
          </Button>
        </div>
      </form>

      <SettingsSection id="payments" title="Payments">
        <p className="text-sm font-medium" data-tf-payments-connected>
          {paymentsConnected ? "Connected" : "Not connected"}
        </p>
        <p className="text-sm font-medium">{stripe.headline}</p>
        <p className="text-sm text-muted-foreground">{stripe.detail}</p>
        <dl className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs text-muted-foreground">Charges</dt>
            <dd>{business.stripe_charges_enabled ? "Enabled" : "Off"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Transfers</dt>
            <dd>
              {business.stripe_transfers_capability_active ? "Active" : "Off"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Payouts</dt>
            <dd>{business.stripe_payouts_enabled ? "Enabled" : "Off"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Details submitted</dt>
            <dd>{business.stripe_details_submitted ? "Yes" : "No"}</dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">
          This is how buyers pay you. Jelillow billing (your £19/month
          subscription plus per-order fees) is separate, below.
        </p>
        {!business.stripe_charges_enabled ||
        !business.stripe_transfers_capability_active ? (
          <Button
            type="button"
            disabled={billingPending}
            onClick={() => openStripeConnect()}
          >
            {billingPending
              ? "Opening Stripe…"
              : business.stripe_connected_account_id
                ? "Finish your payment setup"
                : "Connect Stripe"}
          </Button>
        ) : null}
      </SettingsSection>

      <SettingsSection id="billing" title="Billing">
        <p className="text-sm font-medium">{business.billingCopy.headline}</p>
        <p className="text-sm text-muted-foreground">
          {business.billingCopy.detail}
        </p>
        {business.billingCopy.action === "manage" && (
          <Button
            type="button"
            variant="outline"
            disabled={billingPending}
            onClick={() => openBilling("portal")}
          >
            {billingPending ? "Opening…" : "Manage billing"}
          </Button>
        )}
        {business.billingCopy.action === "start_trial" && (
          <Button
            type="button"
            disabled={billingPending}
            onClick={() => openBilling("trial")}
          >
            {billingPending ? "Redirecting to Stripe…" : "Start your free trial"}
          </Button>
        )}
      </SettingsSection>

      <SettingsSection id="whatsapp" title="WhatsApp">
        <p className="text-sm font-medium">{whatsapp.headline}</p>
        {whatsapp.formattedPhone ? (
          <p
            className="font-sans text-sm tabular-nums text-[var(--tf-text-primary)]"
            data-tf-whatsapp-phone
          >
            {whatsapp.formattedPhone}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{whatsapp.detail}</p>
        )}
      </SettingsSection>
    </div>
  );
}

function AccentPicker({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled: boolean;
}) {
  const parsed = parseAccentHex(value);
  const preview = resolveStorefrontAccent(parsed);
  const previewText = accentForeground(preview);
  const isDefault = parsed === null;

  return (
    <div className="space-y-2 pt-2">
      <Label>Shop accent colour</Label>
      <p className="text-xs text-muted-foreground">
        Used on your public storefront&apos;s buttons. Leave as Jelillow amber
        unless you want a colour of your own. Save settings to apply.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {STOREFRONT_ACCENT_PRESETS.map((preset) => {
          const selected =
            preset.value === null ? isDefault : parsed === preset.value;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              aria-label={preset.label}
              title={preset.label}
              onClick={() => onChange(preset.value ?? "")}
              className={`size-8 rounded-full border-2 ${
                selected ? "border-foreground" : "border-transparent"
              } disabled:opacity-50`}
              style={{
                backgroundColor: preset.value ?? TRADEFLOW_STOREFRONT_ACCENT,
              }}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          id="storefront-accent"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={TRADEFLOW_STOREFRONT_ACCENT}
          disabled={disabled}
          className="max-w-[10rem]"
          aria-label="Custom accent hex"
        />
        <span
          className="inline-flex h-8 items-center rounded-lg px-3 text-xs font-semibold"
          style={{ backgroundColor: preview, color: previewText }}
        >
          Add to cart
        </span>
      </div>
    </div>
  );
}
