export type StripeConnectFlags = {
  connectedAccountId: string | null;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
};

/**
 * Map stripe_charges_enabled / stripe_payouts_enabled / stripe_details_submitted
 * to seller-facing copy. All eight boolean combinations collapse to three
 * headlines:
 *
 *   charges on                  → Payments: Active
 *   charges off, details on     → Payments: Pending Stripe review
 *   charges off, details off    → Payments: Setup incomplete
 */
export function stripePaymentsStatus(flags: StripeConnectFlags): {
  headline: string;
  detail: string;
} {
  const connected = Boolean(flags.connectedAccountId);

  if (flags.chargesEnabled) {
    if (flags.payoutsEnabled) {
      return {
        headline: "Payments: Active",
        detail: "Charges and payouts are enabled on this Stripe account.",
      };
    }
    return {
      headline: "Payments: Active",
      detail:
        "You can take payments. Payouts are still pending Stripe approval.",
    };
  }

  if (flags.detailsSubmitted) {
    return {
      headline: "Payments: Pending Stripe review",
      detail:
        "Onboarding details were submitted. Stripe has not enabled charges yet.",
    };
  }

  return {
    headline: "Payments: Setup incomplete",
    detail: connected
      ? "Stripe onboarding is not finished, so charges are not enabled yet."
      : "No Stripe account is connected yet.",
  };
}

/** Twilio WhatsApp sandbox number used in Jelillow testing. */
export const WHATSAPP_SANDBOX_E164 = "+14155238886";

export function isWhatsAppSandboxNumber(phoneE164: string | null): boolean {
  const digits = (phoneE164 ?? "").replace(/\D/g, "");
  const sandboxDigits = WHATSAPP_SANDBOX_E164.replace(/\D/g, "");
  return Boolean(digits) && digits === sandboxDigits;
}

/** Display form for E.164, e.g. +14155238886 → +1 415 523 8886. */
export function formatWhatsAppPhoneDisplay(phoneE164: string): string {
  const trimmed = phoneE164.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    return `+1 ${digits.slice(1, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `+1 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
  }
  if (digits.length === 12 && digits.startsWith("44")) {
    return `+44 ${digits.slice(2, 6)} ${digits.slice(6)}`;
  }
  if (trimmed.startsWith("+") && digits.length > 3) {
    return `+${digits}`;
  }
  return trimmed || digits;
}

export function whatsappConnectionStatus(phoneE164: string | null): {
  headline: string;
  detail: string;
  formattedPhone: string | null;
  isSandbox: boolean;
} {
  const phone = phoneE164?.trim() ?? "";
  if (phone) {
    const isSandbox = isWhatsAppSandboxNumber(phone);
    const formattedPhone = formatWhatsAppPhoneDisplay(phone);
    return {
      headline: isSandbox ? "WhatsApp sandbox" : "WhatsApp: Connected",
      detail: isSandbox
        ? formattedPhone
        : `Inbound number ${formattedPhone}.`,
      formattedPhone,
      isSandbox,
    };
  }
  return {
    headline: "WhatsApp: Not connected",
    detail: "No WhatsApp number is mapped to this business yet.",
    formattedPhone: null,
    isSandbox: false,
  };
}
