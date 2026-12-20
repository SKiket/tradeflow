-- Step 34b-2d: automatic label buying at each shop's daily cut-off + purchase lock.
-- Additive only. No new SECURITY DEFINER functions.

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS auto_labels_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS labels_claimed_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS label_auto_failure text NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS label_auto_notified_at timestamptz NULL;

INSERT INTO public.cron_heartbeats (job_name, last_status)
VALUES ('auto-labels', 'never')
ON CONFLICT (job_name) DO NOTHING;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron extension not available, skipping auto-labels schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'auto-labels') THEN
    PERFORM cron.unschedule('auto-labels');
  END IF;
  PERFORM cron.schedule(
    'auto-labels',
    '5 * * * *',
    $job$SELECT public.invoke_app_cron('/api/cron/auto-labels')$job$
  );
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'cron.job not available, skipping auto-labels schedule';
  WHEN undefined_function THEN
    RAISE NOTICE 'cron.schedule not available, skipping auto-labels schedule';
  WHEN OTHERS THEN
    RAISE NOTICE 'auto-labels schedule skipped: %', SQLERRM;
END
$cron$;
