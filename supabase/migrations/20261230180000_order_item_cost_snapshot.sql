-- Step 58c: remember the unit cost of each order line at the time of sale.
-- Additive only. Do not apply from the app; apply after review.
-- NULL means the cost was not set when the line was created. It is never
-- treated as zero. Existing order lines stay NULL (no backfill).

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS cost_pence_snapshot integer NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'order_items_cost_pence_snapshot_check'
      AND conrelid = 'public.order_items'::regclass
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_cost_pence_snapshot_check
      CHECK (cost_pence_snapshot IS NULL OR cost_pence_snapshot >= 0);
  END IF;
END $$;

COMMENT ON COLUMN public.order_items.cost_pence_snapshot IS
  'Per-unit cost in pence copied from product_variants.avg_cost_pence when the order line is created. NULL means cost was not set at that time and must not be treated as zero. Existing rows stay NULL; there is no backfill.';
