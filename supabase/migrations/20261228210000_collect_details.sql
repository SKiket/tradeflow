-- Step 54a: seller collection address, hours, and instructions.
-- Additive only. Do not apply from the app; apply after review.

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS collect_address text NULL;
ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS collect_hours text NULL;
ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS collect_instructions text NULL;

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_collect_address_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_collect_address_check
  CHECK (collect_address IS NULL OR char_length(collect_address) <= 300);

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_collect_hours_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_collect_hours_check
  CHECK (collect_hours IS NULL OR char_length(collect_hours) <= 300);

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_collect_instructions_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_collect_instructions_check
  CHECK (collect_instructions IS NULL OR char_length(collect_instructions) <= 300);

COMMENT ON COLUMN public.businesses.collect_address IS
  'Where buyers collect in person. Shown when a collection order is ready.';
COMMENT ON COLUMN public.businesses.collect_hours IS
  'Collection days and hours shown to buyers.';
COMMENT ON COLUMN public.businesses.collect_instructions IS
  'Short collection instructions shown to buyers.';
