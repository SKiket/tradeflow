-- Step 52a: product length/width/height and a packing-estimated flag.
-- Additive only. Do not apply from the app. Null measurements stay unused
-- until the seller fills them in. Size class is derived in the app.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS length_mm integer NULL;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS width_mm integer NULL;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS height_mm integer NULL;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS packing_estimated boolean NOT NULL DEFAULT false;

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_length_mm_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_length_mm_check
  CHECK (length_mm IS NULL OR length_mm > 0);

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_width_mm_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_width_mm_check
  CHECK (width_mm IS NULL OR width_mm > 0);

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_height_mm_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_height_mm_check
  CHECK (height_mm IS NULL OR height_mm > 0);

COMMENT ON COLUMN public.products.length_mm IS
  'Packed length in millimetres. Null until the seller enters measurements.';
COMMENT ON COLUMN public.products.width_mm IS
  'Packed width in millimetres. Null until the seller enters measurements.';
COMMENT ON COLUMN public.products.height_mm IS
  'Packed height in millimetres. Null until the seller enters measurements.';
COMMENT ON COLUMN public.products.packing_estimated IS
  'True when weight or measurements came from a typical-item preset or a name hint.';
