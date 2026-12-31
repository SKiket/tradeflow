export const EVENT_STATUSES = ["draft", "published", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const TICKET_STATUSES = [
  "held",
  "valid",
  "checked_in",
  "cancelled",
  "refunded",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const REFUND_CUTOFF_HOURS = [0, 24, 48, 72, 168] as const;
export type RefundCutoffHours = (typeof REFUND_CUTOFF_HOURS)[number];

export const EVENT_TIMEZONE = "Europe/London";

export type EventRow = {
  id: string;
  business_id: string;
  title: string;
  description: string | null;
  venue: string | null;
  starts_at: string;
  ends_at: string | null;
  status: EventStatus;
  cancelled_at: string | null;
};

export type TicketTypeRow = {
  id: string;
  event_id: string;
  business_id: string;
  name: string;
  price_pence: number;
  quantity: number;
  max_per_order: number;
  sort_order: number;
  archived_at: string | null;
};

export function isEventStatus(value: unknown): value is EventStatus {
  return EVENT_STATUSES.includes(value as EventStatus);
}

export function isRefundCutoffHours(value: unknown): value is RefundCutoffHours {
  return REFUND_CUTOFF_HOURS.includes(Number(value) as RefundCutoffHours);
}
