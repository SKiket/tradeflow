-- Step 33a: optional product weight + packed parcels on the delivery quote.
-- Additive only. Null weight_grams = use the size-class default at quote time.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS weight_grams integer NULL;

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_weight_grams_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_weight_grams_check
  CHECK (
    weight_grams IS NULL
    OR (weight_grams BETWEEN 1 AND 30000)
  );

COMMENT ON COLUMN public.products.weight_grams IS
  'Optional packed weight in grams (1–30000). Null = use the size-class default for delivery quoting.';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_parcels jsonb NULL;

COMMENT ON COLUMN public.orders.delivery_parcels IS
  'Packed parcels for a delivery quote: [{size, weightGrams, units}]. Null for collect / unset.';
