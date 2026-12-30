-- Step 59c: booking payment columns and an atomic opening-hours replace.
-- Additive and idempotent. Do not apply from the app; apply after review.

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS application_fee_pence integer NULL
    CHECK (application_fee_pence IS NULL OR application_fee_pence >= 0);

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS seller_transfer_pence integer NULL
    CHECK (seller_transfer_pence IS NULL OR seller_transfer_pence >= 0);

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS stripe_payment_intent_id text NULL;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS payment_failed_at timestamptz NULL;

COMMENT ON COLUMN public.bookings.application_fee_pence IS
  'Platform fee kept on the amount paid through Stripe Checkout, in integer pence.';
COMMENT ON COLUMN public.bookings.seller_transfer_pence IS
  'Fixed destination-charge transfer to the shop, in integer pence. fee + transfer = amount paid.';
COMMENT ON COLUMN public.bookings.stripe_payment_intent_id IS
  'Stripe PaymentIntent for the booking payment, written by the webhook.';
COMMENT ON COLUMN public.bookings.payment_failed_at IS
  'Set when an async Checkout payment fails.';

CREATE OR REPLACE FUNCTION public.replace_provider_opening_hours(
  p_provider_id uuid,
  p_rows jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_business_id uuid;
BEGIN
  -- RLS hides other shops' providers from the caller.
  SELECT p.business_id
    INTO v_business_id
    FROM public.providers AS p
   WHERE p.id = p_provider_id;

  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'provider_not_found';
  END IF;

  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'invalid_hours';
  END IF;

  DELETE FROM public.opening_hours
   WHERE provider_id = p_provider_id
     AND business_id = v_business_id;

  INSERT INTO public.opening_hours (business_id, provider_id, weekday, opens, closes)
  SELECT
    v_business_id,
    p_provider_id,
    r.weekday,
    r.opens,
    r.closes
  FROM pg_catalog.jsonb_to_recordset(p_rows) AS r(weekday smallint, opens time, closes time);
END;
$$;

REVOKE ALL ON FUNCTION public.replace_provider_opening_hours(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_provider_opening_hours(uuid, jsonb) TO authenticated;
