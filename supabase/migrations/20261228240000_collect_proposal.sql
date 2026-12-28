-- Step 54d: buyer collection time proposal, stored as the buyer's own words.
-- Additive only. Do not apply from the app; apply after review.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_proposed_text text NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_proposed_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_confirmed_at timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'orders_collect_proposed_text_len'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_collect_proposed_text_len
      CHECK (
        collect_proposed_text IS NULL
        OR char_length(collect_proposed_text) <= 300
      );
  END IF;
END $$;

COMMENT ON COLUMN public.orders.collect_proposed_text IS
  'Buyer collection time proposal, stored as written. Latest proposal wins.';
COMMENT ON COLUMN public.orders.collect_proposed_at IS
  'When the latest collection time proposal arrived.';
COMMENT ON COLUMN public.orders.collect_confirmed_at IS
  'When the seller confirmed the latest collection time proposal.';
