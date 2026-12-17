import { ORDER_STATUS } from "@/lib/orders/status";

/** Statuses shown in the seller dashboard (excludes unused legacy PENDING). */
export const SELLER_STATUSES = [
  ORDER_STATUS.PENDING_CONFIRMATION,
  ORDER_STATUS.AWAITING_PAYMENT,
  ORDER_STATUS.PAID,
  ORDER_STATUS.DISPATCHED,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.RETURN_REQUESTED,
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURN_DECLINED,
  ORDER_STATUS.RETURNED,
  ORDER_STATUS.REFUND_PENDING,
  ORDER_STATUS.PARTIALLY_REFUNDED,
  ORDER_STATUS.REFUNDED,
  ORDER_STATUS.PAYMENT_FAILED,
  ORDER_STATUS.EXPIRED,
  ORDER_STATUS.CANCELLED,
] as const;

export type SellerStatus = (typeof SELLER_STATUSES)[number];

const STATUS_LABELS: Record<string, string> = {
  [ORDER_STATUS.PENDING_CONFIRMATION]: "Pending confirmation",
  [ORDER_STATUS.AWAITING_PAYMENT]: "Awaiting payment",
  [ORDER_STATUS.PAID]: "Paid",
  [ORDER_STATUS.DISPATCHED]: "Dispatched",
  [ORDER_STATUS.DELIVERED]: "Delivered",
  [ORDER_STATUS.RETURN_REQUESTED]: "Return requested",
  [ORDER_STATUS.RETURN_APPROVED]: "Return approved",
  [ORDER_STATUS.RETURN_DECLINED]: "Return declined",
  [ORDER_STATUS.RETURNED]: "Returned",
  [ORDER_STATUS.REFUND_PENDING]: "Refund pending",
  [ORDER_STATUS.PARTIALLY_REFUNDED]: "Partially refunded",
  [ORDER_STATUS.REFUNDED]: "Refunded",
  [ORDER_STATUS.PAYMENT_FAILED]: "Payment failed",
  [ORDER_STATUS.EXPIRED]: "Expired",
  [ORDER_STATUS.CANCELLED]: "Cancelled",
  [ORDER_STATUS.PENDING]: "Pending",
};

/** Tone classes — kit Dec 2026 order-status chips (label still carries the status). */
const STATUS_TONE = {
  awaiting:
    "border border-tradeflow-status-warning-border bg-tradeflow-status-warning text-tradeflow-status-warning-text",
  paid: "border border-tradeflow-status-paid-border bg-tradeflow-status-paid text-tradeflow-status-paid-text",
  dispatched:
    "border border-tradeflow-status-info-border bg-tradeflow-status-info text-tradeflow-status-info-text",
  delivered:
    "border border-tradeflow-status-delivered-border bg-tradeflow-status-delivered text-tradeflow-status-delivered-text",
  attention:
    "border border-tradeflow-status-attention-border bg-tradeflow-status-attention text-tradeflow-status-attention-text",
  refunded:
    "border border-tradeflow-status-refunded-border bg-tradeflow-status-refunded text-tradeflow-status-refunded-text",
  danger:
    "border border-tradeflow-status-danger-border bg-tradeflow-status-danger text-tradeflow-status-danger-text",
  neutral:
    "border border-tradeflow-status-neutral-border bg-tradeflow-status-neutral text-tradeflow-status-neutral-text",
  /** Soft mint wash for banners / non-chip success notices. */
  success:
    "border border-tradeflow-status-success-border bg-tradeflow-status-success text-tradeflow-status-success-text",
} as const;

/** Distinct badge tones so a seller can scan status at a glance. */
const STATUS_BADGE: Record<string, string> = {
  [ORDER_STATUS.PENDING_CONFIRMATION]: STATUS_TONE.awaiting,
  [ORDER_STATUS.AWAITING_PAYMENT]: STATUS_TONE.awaiting,
  [ORDER_STATUS.PAID]: STATUS_TONE.paid,
  [ORDER_STATUS.DISPATCHED]: STATUS_TONE.dispatched,
  [ORDER_STATUS.DELIVERED]: STATUS_TONE.delivered,
  [ORDER_STATUS.RETURN_REQUESTED]: STATUS_TONE.attention,
  [ORDER_STATUS.RETURN_APPROVED]: STATUS_TONE.dispatched,
  [ORDER_STATUS.RETURN_DECLINED]: STATUS_TONE.danger,
  [ORDER_STATUS.RETURNED]: STATUS_TONE.dispatched,
  [ORDER_STATUS.REFUND_PENDING]: STATUS_TONE.attention,
  [ORDER_STATUS.PARTIALLY_REFUNDED]: STATUS_TONE.attention,
  [ORDER_STATUS.REFUNDED]: STATUS_TONE.refunded,
  [ORDER_STATUS.PAYMENT_FAILED]: STATUS_TONE.danger,
  [ORDER_STATUS.EXPIRED]: STATUS_TONE.neutral,
  [ORDER_STATUS.CANCELLED]: STATUS_TONE.neutral,
  [ORDER_STATUS.PENDING]: STATUS_TONE.neutral,
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

export function statusBadgeClass(status: string): string {
  return STATUS_BADGE[status] ?? STATUS_TONE.neutral;
}

export function formatPence(pence: number): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
  }).format(pence / 100);
}

export function poundsToPence(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function penceToPoundsInput(pence: number): string {
  return (pence / 100).toFixed(2);
}

export function formatDateTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(iso));
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("day")} ${value("month")} ${value("year")}, ${value("hour")}:${value("minute")}`;
}

/** Supabase nested selects may return an object or a single-element array. */
export function unwrapRelation<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}
