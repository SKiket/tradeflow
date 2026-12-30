-- Step 59d: booking cancellation policy, refund stamps, and 24h reminders.
-- Additive and idempotent. Do not apply from the app; apply after review.
-- Does not change any cron secret or existing schedule.

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS booking_free_cancel_hours integer NOT NULL DEFAULT 24;

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS booking_policy_note text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_booking_free_cancel_hours_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_booking_free_cancel_hours_check
      CHECK (booking_free_cancel_hours IN (0, 2, 6, 12, 24, 48, 72));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_booking_policy_note_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_booking_policy_note_check
      CHECK (
        booking_policy_note IS NULL
        OR char_length(booking_policy_note) <= 300
      );
  END IF;
END $$;

COMMENT ON COLUMN public.businesses.booking_free_cancel_hours IS
  'Hours before starts_at when a buyer may cancel for a full refund. 0 means no free buyer cancellation.';
COMMENT ON COLUMN public.businesses.booking_policy_note IS
  'Optional shop note shown with the cancellation policy. Max 300 characters.';

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS buyer_lang text NOT NULL DEFAULT 'en';

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS confirmation_sent_at timestamptz NULL;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS reminder_sent_at timestamptz NULL;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz NULL;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS cancelled_by text NULL;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS refunded_pence integer NOT NULL DEFAULT 0;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'none';

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS refund_failed_reason text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_buyer_lang_check'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_buyer_lang_check
      CHECK (buyer_lang IN ('en', 'fr'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_cancelled_by_check'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_cancelled_by_check
      CHECK (
        cancelled_by IS NULL
        OR cancelled_by IN ('buyer', 'seller', 'system')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_refunded_pence_check'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_refunded_pence_check
      CHECK (refunded_pence >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_refund_status_check'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_refund_status_check
      CHECK (refund_status IN ('none', 'pending', 'done', 'failed'));
  END IF;
END $$;

COMMENT ON COLUMN public.bookings.buyer_lang IS
  'Buyer page language at booking creation: en or fr.';
COMMENT ON COLUMN public.bookings.confirmation_sent_at IS
  'When the booking confirmation WhatsApp was claimed/sent. Conditional updates keep this idempotent.';
COMMENT ON COLUMN public.bookings.reminder_sent_at IS
  'When the 24h booking reminder WhatsApp was claimed/sent.';
COMMENT ON COLUMN public.bookings.cancelled_at IS
  'When the booking was cancelled.';
COMMENT ON COLUMN public.bookings.cancelled_by IS
  'Who cancelled: buyer, seller, or system.';
COMMENT ON COLUMN public.bookings.refunded_pence IS
  'Amount refunded to the buyer in integer pence.';
COMMENT ON COLUMN public.bookings.refund_status IS
  'none | pending | done | failed.';
COMMENT ON COLUMN public.bookings.refund_failed_reason IS
  'Seller-visible reason when refund_status is failed.';

INSERT INTO public.cron_heartbeats (job_name, last_status)
VALUES ('booking-reminders', 'never')
ON CONFLICT (job_name) DO NOTHING;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron extension not available, skipping booking-reminders schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'booking-reminders') THEN
    PERFORM cron.unschedule('booking-reminders');
  END IF;
  PERFORM cron.schedule(
    'booking-reminders',
    '*/15 * * * *',
    $job$SELECT public.invoke_app_cron('/api/cron/booking-reminders')$job$
  );
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'cron.job not available, skipping booking-reminders schedule';
  WHEN undefined_function THEN
    RAISE NOTICE 'cron.schedule not available, skipping booking-reminders schedule';
  WHEN OTHERS THEN
    RAISE NOTICE 'booking-reminders schedule skipped: %', SQLERRM;
END
$cron$;
