-- Step 60: marketing consent timestamps, last activity, 2-year anonymisation.
-- Additive and idempotent. Do not apply from the app; apply after review.
-- Does not change any cron secret or existing schedule.

-- ---------------------------------------------------------------------------
-- customers consent + activity
-- ---------------------------------------------------------------------------

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS marketing_opted_in_at timestamptz NULL;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS marketing_consent_source text NULL;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS marketing_opted_out_at timestamptz NULL;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS last_activity_at timestamptz NULL;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS anonymised_at timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'customers_marketing_consent_source_check'
      AND conrelid = 'public.customers'::regclass
  ) THEN
    ALTER TABLE public.customers
      ADD CONSTRAINT customers_marketing_consent_source_check
      CHECK (
        marketing_consent_source IS NULL
        OR marketing_consent_source IN (
          'storefront_checkout',
          'booking',
          'whatsapp_reply',
          'seller_manual',
          'import',
          'legacy'
        )
      );
  END IF;
END $$;

COMMENT ON COLUMN public.customers.marketing_opted_in_at IS
  'When marketing opt-in was last recorded. NULL for legacy opt-in we cannot date.';
COMMENT ON COLUMN public.customers.marketing_consent_source IS
  'Where the current or last opt-in came from.';
COMMENT ON COLUMN public.customers.marketing_opted_out_at IS
  'When marketing was last opted out. Opt-out wins until a later explicit opt-in.';
COMMENT ON COLUMN public.customers.last_activity_at IS
  'Latest order, booking, quote, or inbound message. Falls back to created_at.';
COMMENT ON COLUMN public.customers.anonymised_at IS
  'Set when the 2-year inactivity job or erase path stripped personal data.';

-- Existing opted-in rows: record that consent predates this log. Do not invent a time.
UPDATE public.customers
SET marketing_consent_source = 'legacy'
WHERE broadcast_opt_in IS TRUE
  AND marketing_consent_source IS NULL
  AND anonymised_at IS NULL;

UPDATE public.customers c
SET last_activity_at = src.activity_at
FROM (
  SELECT
    c2.id,
    GREATEST(
      c2.created_at,
      COALESCE(c2.last_order_at, c2.created_at),
      COALESCE((
        SELECT MAX(o.created_at)
        FROM public.orders o
        WHERE o.customer_id = c2.id
      ), c2.created_at),
      COALESCE((
        SELECT MAX(b.created_at)
        FROM public.bookings b
        WHERE b.customer_id = c2.id
      ), c2.created_at),
      COALESCE((
        SELECT MAX(q.created_at)
        FROM public.quotes q
        WHERE q.customer_id = c2.id
      ), c2.created_at),
      COALESCE((
        SELECT MAX(m.created_at)
        FROM public.messages m
        WHERE m.customer_id = c2.id
          AND m.direction = 'inbound'
      ), c2.created_at)
    ) AS activity_at
  FROM public.customers c2
) src
WHERE c.id = src.id
  AND c.last_activity_at IS NULL;

CREATE INDEX IF NOT EXISTS customers_last_activity_anonymise_idx
  ON public.customers (last_activity_at)
  WHERE anonymised_at IS NULL;

-- ---------------------------------------------------------------------------
-- one anonymise implementation
-- phone_e164 is NOT NULL + UNIQUE (business_id, phone_e164), so a non-routable
-- placeholder is required. Inbound WhatsApp matches E.164 only.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.anonymise_customer(
  p_customer_id uuid,
  p_name text DEFAULT 'Former customer'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.customers%ROWTYPE;
  v_placeholder text;
BEGIN
  SELECT * INTO v_row
  FROM public.customers
  WHERE id = p_customer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_row.anonymised_at IS NOT NULL OR v_row.deleted_at IS NOT NULL THEN
    RETURN false;
  END IF;

  v_placeholder := 'anon:' || replace(p_customer_id::text, '-', '');

  UPDATE public.customers
  SET
    name = COALESCE(NULLIF(p_name, ''), 'Former customer'),
    phone_e164 = v_placeholder,
    channel_identifiers = '{}'::jsonb,
    addresses = '[]'::jsonb,
    notes = NULL,
    tags = NULL,
    broadcast_opt_in = false,
    marketing_opted_out_at = COALESCE(marketing_opted_out_at, now()),
    anonymised_at = now(),
    updated_at = now()
  WHERE id = p_customer_id
    AND anonymised_at IS NULL;

  UPDATE public.bookings
  SET
    buyer_name = NULL,
    buyer_phone_e164 = NULL
  WHERE customer_id = p_customer_id;

  UPDATE public.quotes
  SET
    buyer_name = NULL,
    buyer_phone_e164 = NULL
  WHERE customer_id = p_customer_id;

  RETURN true;
END;
$$;

COMMENT ON FUNCTION public.anonymise_customer(uuid, text) IS
  'Strip customer personal data and booking/quote buyer fields. Does not alter orders or payments.';

REVOKE ALL ON FUNCTION public.anonymise_customer(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.anonymise_customer(uuid, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymise_customer(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.anonymise_customer(uuid, text) TO postgres;

CREATE OR REPLACE FUNCTION public.anonymise_inactive_customers(p_cutoff timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_count integer := 0;
BEGIN
  IF p_cutoff IS NULL THEN
    RAISE EXCEPTION 'p_cutoff is required';
  END IF;

  FOR v_id IN
    SELECT c.id
    FROM public.customers c
    WHERE c.anonymised_at IS NULL
      AND c.deleted_at IS NULL
      AND COALESCE(c.last_activity_at, c.created_at) < p_cutoff
    ORDER BY COALESCE(c.last_activity_at, c.created_at) ASC
    LIMIT 200
  LOOP
    IF public.anonymise_customer(v_id, 'Former customer') THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.anonymise_inactive_customers(timestamptz) IS
  'Anonymise up to 200 customers whose last activity is older than p_cutoff. Idempotent.';

REVOKE ALL ON FUNCTION public.anonymise_inactive_customers(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.anonymise_inactive_customers(timestamptz) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymise_inactive_customers(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.anonymise_inactive_customers(timestamptz) TO postgres;

-- ---------------------------------------------------------------------------
-- heartbeat + weekly Sunday 03:17 UTC
-- ---------------------------------------------------------------------------

INSERT INTO public.cron_heartbeats (job_name, last_status)
VALUES ('customer-anonymise', 'never')
ON CONFLICT (job_name) DO NOTHING;

DO $cron$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron extension not available, skipping customer-anonymise schedule';
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'customer-anonymise') THEN
    PERFORM cron.unschedule('customer-anonymise');
  END IF;
  PERFORM cron.schedule(
    'customer-anonymise',
    '17 3 * * 0',
    $job$SELECT public.invoke_app_cron('/api/cron/customer-anonymise')$job$
  );
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'cron.job not available, skipping customer-anonymise schedule';
  WHEN undefined_function THEN
    RAISE NOTICE 'cron.schedule not available, skipping customer-anonymise schedule';
  WHEN OTHERS THEN
    RAISE NOTICE 'customer-anonymise schedule skipped: %', SQLERRM;
END
$cron$;
