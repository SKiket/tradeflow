-- Step 34b-3a: seller pack reminders before cut-off, and next morning if still late.
-- Additive only. No new SECURITY DEFINER functions.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pack_reminder_1_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pack_reminder_2_at timestamptz NULL;

INSERT INTO public.cron_heartbeats (job_name, last_status)
VALUES ('pack-reminders', 'never')
ON CONFLICT (job_name) DO NOTHING;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron extension not available, skipping pack-reminders schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'pack-reminders') THEN
    PERFORM cron.unschedule('pack-reminders');
  END IF;
  PERFORM cron.schedule(
    'pack-reminders',
    '10 * * * *',
    $job$SELECT public.invoke_app_cron('/api/cron/pack-reminders')$job$
  );
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'cron.job not available, skipping pack-reminders schedule';
  WHEN undefined_function THEN
    RAISE NOTICE 'cron.schedule not available, skipping pack-reminders schedule';
  WHEN OTHERS THEN
    RAISE NOTICE 'pack-reminders schedule skipped: %', SQLERRM;
END
$cron$;
