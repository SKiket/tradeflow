-- Step 54c: collection reminder and overdue seller prompt stamps.
-- Additive only. Do not apply from the app; apply after review.
-- Orders with collect_by NULL are ignored by the cron.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_reminder_sent_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_overdue_notified_at timestamptz NULL;

COMMENT ON COLUMN public.orders.collect_reminder_sent_at IS
  'When the buyer was reminded that a collect order is still waiting. Reset when collect_by is extended.';
COMMENT ON COLUMN public.orders.collect_overdue_notified_at IS
  'When the seller was asked what to do after collect_by passed. Reset when collect_by is extended.';

INSERT INTO public.cron_heartbeats (job_name, last_status)
VALUES ('collection-reminders', 'never')
ON CONFLICT (job_name) DO NOTHING;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron extension not available, skipping collection-reminders schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'collection-reminders') THEN
    PERFORM cron.unschedule('collection-reminders');
  END IF;
  PERFORM cron.schedule(
    'collection-reminders',
    '15 * * * *',
    $job$SELECT public.invoke_app_cron('/api/cron/collection-reminders')$job$
  );
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'cron.job not available, skipping collection-reminders schedule';
  WHEN undefined_function THEN
    RAISE NOTICE 'cron.schedule not available, skipping collection-reminders schedule';
  WHEN OTHERS THEN
    RAISE NOTICE 'collection-reminders schedule skipped: %', SQLERRM;
END
$cron$;
