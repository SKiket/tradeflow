import type { SupportedLang } from "@/lib/i18n";
import { resolveLang } from "@/lib/i18n";

/** Shippo tracking_status values shown on the buyer tracking page. */
export type CarrierTrackingStatus =
  | "PRE_TRANSIT"
  | "TRANSIT"
  | "DELIVERED"
  | "RETURNED"
  | "FAILURE";

const KNOWN = new Set<string>([
  "PRE_TRANSIT",
  "TRANSIT",
  "DELIVERED",
  "RETURNED",
  "FAILURE",
]);

export function parseCarrierTrackingStatus(
  raw: string | null | undefined,
): CarrierTrackingStatus | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (!KNOWN.has(upper) || upper === "UNKNOWN") return null;
  return upper as CarrierTrackingStatus;
}

const LABELS: Record<
  CarrierTrackingStatus,
  Record<SupportedLang, string>
> = {
  PRE_TRANSIT: {
    en: "Label created, waiting for the carrier",
    fr: "Étiquette créée, en attente du transporteur",
  },
  TRANSIT: {
    en: "On its way",
    fr: "En cours d'acheminement",
  },
  DELIVERED: {
    en: "Delivered",
    fr: "Livré",
  },
  RETURNED: {
    en: "Returned to the seller",
    fr: "Retourné au vendeur",
  },
  FAILURE: {
    en: "Delivery problem. The seller has been told and will be in touch.",
    fr: "Problème de livraison. Le vendeur a été informé et vous contactera.",
  },
};

/** Kit chip tones for carrier tracking (same tokens as order-status chips). */
export function carrierTrackingToneClass(
  status: CarrierTrackingStatus,
): string {
  switch (status) {
    case "PRE_TRANSIT":
      return "border border-tradeflow-status-warning-border bg-tradeflow-status-warning text-tradeflow-status-warning-text";
    case "TRANSIT":
      return "border border-tradeflow-status-info-border bg-tradeflow-status-info text-tradeflow-status-info-text";
    case "DELIVERED":
      return "border border-tradeflow-status-delivered-border bg-tradeflow-status-delivered text-tradeflow-status-delivered-text";
    case "RETURNED":
      return "border border-tradeflow-status-info-border bg-tradeflow-status-info text-tradeflow-status-info-text";
    case "FAILURE":
      return "border border-tradeflow-status-attention-border bg-tradeflow-status-attention text-tradeflow-status-attention-text";
  }
}

export function carrierTrackingLabel(
  status: CarrierTrackingStatus,
  lang: string | null | undefined,
): string {
  const resolved = resolveLang(lang);
  return LABELS[status][resolved];
}

export function carrierTrackingUpdatedLabel(
  iso: string,
  lang: string | null | undefined,
): string {
  const resolved = resolveLang(lang);
  const when = formatTrackingUpdatedAt(iso, resolved);
  return resolved === "fr" ? `Mis à jour ${when}` : `Updated ${when}`;
}

function formatTrackingUpdatedAt(iso: string, lang: SupportedLang): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}
