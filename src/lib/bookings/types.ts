import type {
  AvailabilityService,
  BlockingBooking,
  DaySlots,
  OpeningHoursInterval,
  TimeOffInterval,
} from "@/lib/bookings/availability";

export type {
  AvailabilityService,
  BlockingBooking,
  DaySlots,
  OpeningHoursInterval,
  TimeOffInterval,
};

export const BOOKING_STATUSES = [
  "pending_payment",
  "confirmed",
  "completed",
  "cancelled",
  "no_show",
  "expired",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const PAYMENT_MODES = ["full", "deposit"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const DEPOSIT_TYPES = ["fixed", "percent"] as const;
export type DepositType = (typeof DEPOSIT_TYPES)[number];

export const BOOKING_PAYMENT_OVERRIDES = ["full", "deposit"] as const;
export type BookingPaymentOverride = (typeof BOOKING_PAYMENT_OVERRIDES)[number];

/** Database opening_hours.weekday: 0 = Monday … 6 = Sunday. */
export type DbWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type ProviderRow = {
  id: string;
  business_id: string;
  name: string;
  active: boolean;
  sort_order: number;
  created_at: string;
  deleted_at: string | null;
};

export type ServiceRow = {
  id: string;
  business_id: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  buffer_minutes: number;
  price_pence: number;
  payment_mode: PaymentMode;
  deposit_type: DepositType;
  deposit_value: number;
  active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type OpeningHoursRow = {
  id: string;
  business_id: string;
  provider_id: string;
  weekday: DbWeekday;
  opens: string;
  closes: string;
};

export type TimeOffRow = {
  id: string;
  business_id: string;
  provider_id: string | null;
  starts_at: string;
  ends_at: string;
  reason: string | null;
};

export type BookingRow = {
  id: string;
  business_id: string;
  provider_id: string;
  service_id: string;
  customer_id: string | null;
  buyer_name: string | null;
  buyer_phone_e164: string | null;
  starts_at: string;
  ends_at: string;
  status: BookingStatus;
  price_pence_snapshot: number;
  payment_mode_snapshot: PaymentMode;
  deposit_pence_snapshot: number;
  paid_pence: number;
  booking_ref: string;
  hold_expires_at: string | null;
  stripe_checkout_session_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Availability engine weekdays are ISO (1 = Monday … 7 = Sunday).
 * Database opening_hours.weekday is 0 = Monday … 6 = Sunday.
 */
export function dbWeekdayToEngine(weekday: DbWeekday): number {
  return weekday + 1;
}

export function openingHoursRowToEngine(
  row: Pick<OpeningHoursRow, "weekday" | "opens" | "closes">,
): OpeningHoursInterval {
  return {
    weekday: dbWeekdayToEngine(row.weekday),
    start: row.opens.slice(0, 5),
    end: row.closes.slice(0, 5),
  };
}

export function isValidTimeZone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat("en-GB", { timeZone: timezone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}
