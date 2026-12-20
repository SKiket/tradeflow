-- Step 34a-1: seller dispatch schedule + estimated delivery dates (Standard).
-- Dates are estimates from the seller's own dispatch days.
--
-- businesses.dispatch_days already exists as TEXT[] (legacy weekday names).
-- Convert it in place to integer[] ISO days (Mon=1 … Sun=7). New columns
-- and order date fields are additive.

DO $$
DECLARE
  udt text;
BEGIN
  SELECT c.udt_name INTO udt
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'businesses'
    AND c.column_name = 'dispatch_days';

  IF udt IS NULL THEN
    ALTER TABLE public.businesses
      ADD COLUMN dispatch_days integer[] NOT NULL DEFAULT '{1,2,3,4,5}';
  ELSIF udt = '_text' THEN
    ALTER TABLE public.businesses
      ADD COLUMN dispatch_days_iso integer[];

    UPDATE public.businesses b
    SET dispatch_days_iso = COALESCE((
      SELECT array_agg(iso ORDER BY iso)
      FROM (
        SELECT DISTINCT CASE lower(btrim(v))
          WHEN '1' THEN 1 WHEN 'mon' THEN 1 WHEN 'monday' THEN 1 WHEN 'lundi' THEN 1
          WHEN '2' THEN 2 WHEN 'tue' THEN 2 WHEN 'tuesday' THEN 2 WHEN 'mardi' THEN 2
          WHEN '3' THEN 3 WHEN 'wed' THEN 3 WHEN 'wednesday' THEN 3 WHEN 'mercredi' THEN 3
          WHEN '4' THEN 4 WHEN 'thu' THEN 4 WHEN 'thursday' THEN 4 WHEN 'jeudi' THEN 4
          WHEN '5' THEN 5 WHEN 'fri' THEN 5 WHEN 'friday' THEN 5 WHEN 'vendredi' THEN 5
          WHEN '6' THEN 6 WHEN 'sat' THEN 6 WHEN 'saturday' THEN 6 WHEN 'samedi' THEN 6
          WHEN '7' THEN 7 WHEN 'sun' THEN 7 WHEN 'sunday' THEN 7 WHEN 'dimanche' THEN 7
          ELSE NULL
        END AS iso
        FROM unnest(COALESCE(b.dispatch_days, ARRAY[]::text[])) AS v
      ) mapped
      WHERE iso IS NOT NULL
    ), '{1,2,3,4,5}'::integer[]);

    ALTER TABLE public.businesses DROP COLUMN dispatch_days;
    ALTER TABLE public.businesses RENAME COLUMN dispatch_days_iso TO dispatch_days;
  END IF;
END $$;

UPDATE public.businesses
SET dispatch_days = '{1,2,3,4,5}'
WHERE dispatch_days IS NULL OR cardinality(dispatch_days) < 1;

ALTER TABLE public.businesses
  ALTER COLUMN dispatch_days SET DEFAULT '{1,2,3,4,5}',
  ALTER COLUMN dispatch_days SET NOT NULL;

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS dispatch_cutoff_hour smallint NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS dispatch_handling_days smallint NOT NULL DEFAULT 0;

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_dispatch_days_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_dispatch_days_check
  CHECK (
    cardinality(dispatch_days) >= 1
    AND dispatch_days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]
  );

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_dispatch_cutoff_hour_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_dispatch_cutoff_hour_check
  CHECK (dispatch_cutoff_hour BETWEEN 0 AND 23);

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_dispatch_handling_days_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_dispatch_handling_days_check
  CHECK (dispatch_handling_days BETWEEN 0 AND 2);

COMMENT ON COLUMN public.businesses.dispatch_days IS
  'ISO weekdays the seller sends parcels (Mon=1 … Sun=7). Default Mon–Fri.';
COMMENT ON COLUMN public.businesses.dispatch_cutoff_hour IS
  'Europe/London hour (0–23). Orders paid before this hour on a dispatch day can go out that day.';
COMMENT ON COLUMN public.businesses.dispatch_handling_days IS
  'Extra dispatch days needed to pack (0=same day, 1=next dispatch day, 2=two dispatch days).';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS dispatch_by date NULL,
  ADD COLUMN IF NOT EXISTS estimated_delivery_from date NULL,
  ADD COLUMN IF NOT EXISTS estimated_delivery_to date NULL;

COMMENT ON COLUMN public.orders.dispatch_by IS
  'Estimated dispatch date for a paid delivery order. Null for collect / unset.';
COMMENT ON COLUMN public.orders.estimated_delivery_from IS
  'Start of the estimated Standard delivery window. Null for collect / unset.';
COMMENT ON COLUMN public.orders.estimated_delivery_to IS
  'End of the estimated Standard delivery window. Null for collect / unset.';
