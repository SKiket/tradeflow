/**
 * Canonical cron job registry: path, expected interval, human label.
 * Intervals match pg_cron schedules (see supabase migrations / schedule_*.sql).
 */
export const CRON_JOBS = {
  "payment-chase": {
    path: "/api/cron/payment-chase",
    // every 15 minutes
    intervalMs: 15 * 60 * 1000,
    schedule: "*/15 * * * *",
  },
  "whatsapp-delivery-retry": {
    path: "/api/cron/whatsapp-delivery-retry",
    // every 5 minutes
    intervalMs: 5 * 60 * 1000,
    schedule: "*/5 * * * *",
  },
  "pending-replay": {
    path: "/api/cron/pending-replay",
    // every 15 minutes
    intervalMs: 15 * 60 * 1000,
    schedule: "*/15 * * * *",
  },
  "dispute-reminders": {
    path: "/api/cron/dispute-reminders",
    // hourly at :20
    intervalMs: 60 * 60 * 1000,
    schedule: "20 * * * *",
  },
  "shop-purge": {
    path: "/api/cron/shop-purge",
    // daily 03:15 UTC
    intervalMs: 24 * 60 * 60 * 1000,
    schedule: "15 3 * * *",
  },
  "low-stock-alerts": {
    path: "/api/cron/low-stock-alerts",
    // daily 08:00 UTC
    intervalMs: 24 * 60 * 60 * 1000,
    schedule: "0 8 * * *",
  },
  "analytics-aggregate": {
    path: "/api/cron/analytics-aggregate",
    // hourly
    intervalMs: 60 * 60 * 1000,
    schedule: "0 * * * *",
  },
  "shippo-poll": {
    path: "/api/cron/shippo-poll",
    // every 6 hours
    intervalMs: 6 * 60 * 60 * 1000,
    schedule: "0 */6 * * *",
  },
  "auto-labels": {
    path: "/api/cron/auto-labels",
    // hourly at :05
    intervalMs: 60 * 60 * 1000,
    schedule: "5 * * * *",
  },
  "pack-reminders": {
    path: "/api/cron/pack-reminders",
    // hourly at :10
    intervalMs: 60 * 60 * 1000,
    schedule: "10 * * * *",
  },
  "collection-reminders": {
    path: "/api/cron/collection-reminders",
    // hourly at :15
    intervalMs: 60 * 60 * 1000,
    schedule: "15 * * * *",
  },
  "booking-reminders": {
    path: "/api/cron/booking-reminders",
    // every 15 minutes
    intervalMs: 15 * 60 * 1000,
    schedule: "*/15 * * * *",
  },
  "customer-anonymise": {
    path: "/api/cron/customer-anonymise",
    // weekly Sunday 03:17 UTC
    intervalMs: 7 * 24 * 60 * 60 * 1000,
    schedule: "17 3 * * 0",
  },
  "event-cancellation-refunds": {
    path: "/api/cron/event-cancellation-refunds",
    // every 15 minutes
    intervalMs: 15 * 60 * 1000,
    schedule: "*/15 * * * *",
  },
} as const;

export type CronJobName = keyof typeof CRON_JOBS;

export const CRON_JOB_NAMES = Object.keys(CRON_JOBS) as CronJobName[];

/** Health degrades when last success is older than this many intervals. */
export const CRON_STALE_INTERVAL_MULTIPLIER = 3;

export const CRON_CONSECUTIVE_FAILURE_THRESHOLD = 3;

/** Daily jobs (interval ≥ 24h): never-ran grace before health degrades. */
export const CRON_DAILY_NEVER_RAN_GRACE_MS = 26 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Stale / never-ran threshold for a job (3× interval; daily never-ran = 26h). */
export function cronNeverRanThresholdMs(intervalMs: number): number {
  if (intervalMs >= DAY_MS) return CRON_DAILY_NEVER_RAN_GRACE_MS;
  return intervalMs * CRON_STALE_INTERVAL_MULTIPLIER;
}

/** Overdue threshold after a successful run (always 3× interval). */
export function cronOverdueThresholdMs(intervalMs: number): number {
  return intervalMs * CRON_STALE_INTERVAL_MULTIPLIER;
}
