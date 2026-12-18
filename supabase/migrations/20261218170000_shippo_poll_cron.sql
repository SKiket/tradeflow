-- Step 29b: backup Shippo tracking poll for stuck DISPATCHED orders.
-- Schedules pg_cron → invoke_app_cron('/api/cron/shippo-poll') every 6 hours.
-- No new SECURITY DEFINER functions.

INSERT INTO public.cron_heartbeats (job_name, last_status)
VALUES ('shippo-poll', 'never')
ON CONFLICT (job_name) DO NOTHING;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron extension not available, skipping shippo-poll schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'shippo-poll') THEN
    PERFORM cron.unschedule('shippo-poll');
  END IF;
  PERFORM cron.schedule(
    'shippo-poll',
    '0 */6 * * *',
    $job$SELECT public.invoke_app_cron('/api/cron/shippo-poll')$job$
  );
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'cron.job not available, skipping shippo-poll schedule';
  WHEN undefined_function THEN
    RAISE NOTICE 'cron.schedule not available, skipping shippo-poll schedule';
  WHEN OTHERS THEN
    RAISE NOTICE 'shippo-poll schedule skipped: %', SQLERRM;
END
$cron$;
