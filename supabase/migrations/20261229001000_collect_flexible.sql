-- Step 54e: seller may meet elsewhere; store the agreed place and time as written.
-- Additive only. Do not apply from the app; apply after review.

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS collect_flexible boolean NOT NULL DEFAULT false;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS collect_agreed_text text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'orders_collect_agreed_text_len'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_collect_agreed_text_len
      CHECK (
        collect_agreed_text IS NULL
        OR char_length(collect_agreed_text) <= 300
      );
  END IF;
END $$;

COMMENT ON COLUMN public.businesses.collect_flexible IS
  'When true, buyers may suggest another collection place and time.';
COMMENT ON COLUMN public.orders.collect_agreed_text IS
  'Agreed collection place and time, stored as the parties wrote it.';
