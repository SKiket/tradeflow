-- Step 34b-3b: honest late notice to the buyer + revised estimate.
-- Additive only. No new cron job; pack-reminders already runs hourly.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS late_notice_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS late_notice_attempts smallint NOT NULL DEFAULT 0;
