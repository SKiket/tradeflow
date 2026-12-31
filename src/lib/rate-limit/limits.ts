/** Every rate-limit number lives here. Fixed windows, no escalating bans. */
export const RATE_LIMITS = {
  /** /t/[orderRef] and its return slip, per IP. */
  tracking: { limit: 15, windowSeconds: 60 },
  /** POST /api/t/[orderRef]/return, per IP. */
  returnRequest: { limit: 5, windowSeconds: 600 },
  /** Wrong or missing tracking tokens, per order reference. */
  tokenFailures: { limit: 5, windowSeconds: 900 },
  /** POST /api/storefront/checkout (also the checkout page action), per IP. */
  checkoutMinute: { limit: 5, windowSeconds: 60 },
  checkoutHour: { limit: 30, windowSeconds: 3600 },
  slugAvailable: { limit: 10, windowSeconds: 60 },
  /** /pay/success and /pay/cancelled, per IP. */
  pay: { limit: 15, windowSeconds: 60 },
  /** /s/[slug] and /s/[slug]/p/[productId], per IP. */
  storefront: { limit: 60, windowSeconds: 60 },
  /** /api/internal/test-* when reachable, per IP. */
  internalTest: { limit: 10, windowSeconds: 60 },
  /** GET /api/s/[slug]/book/slots, per IP. */
  bookingSlots: { limit: 30, windowSeconds: 60 },
  /** POST /api/s/[slug]/book and amount preview, per IP. */
  bookingCreateMinute: { limit: 5, windowSeconds: 60 },
  bookingCreateHour: { limit: 20, windowSeconds: 3600 },
  /** /s/[slug]/book and confirmed, per IP. */
  bookingPage: { limit: 60, windowSeconds: 60 },
  /** /s/[slug]/book/manage, per IP. */
  bookingManage: { limit: 15, windowSeconds: 60 },
  /** GET /api/dashboard/customers/export, per seller. */
  customerExport: { limit: 10, windowSeconds: 60 },
  /** Public door page, per IP. */
  doorPage: { limit: 60, windowSeconds: 60 },
  /** POST /api/door/[eventId]/check-in, per IP. A queue of phones at one door. */
  doorCheckIn: { limit: 40, windowSeconds: 60 },
  /** POST /api/door/[eventId]/check-in, per event (all IPs). */
  doorCheckInEvent: { limit: 300, windowSeconds: 60 },
  /** Webhook monitoring only; never blocks. */
  webhookWatch: { limit: 300, windowSeconds: 60 },
  webhookWarn: { limit: 1, windowSeconds: 3600 },
} as const;

export type RateLimitName = keyof typeof RATE_LIMITS;

export const RATE_LIMIT_TIMEOUT_MS = 1500;
export const RATE_LIMIT_ERROR_REPORT_MS = 60_000;
export const RATE_LIMIT_KEY_PART_MAX = 64;
