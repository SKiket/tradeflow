-- Step 54b: collection deadline on orders.
-- Additive only. Do not apply from the app; apply after review.
-- Existing ready orders stay NULL (no deadline shown). Do not backfill.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_by timestamptz NULL;

COMMENT ON COLUMN public.orders.collect_by IS
  'When a collect-in-person order should be collected by. NULL means no deadline is shown.';
