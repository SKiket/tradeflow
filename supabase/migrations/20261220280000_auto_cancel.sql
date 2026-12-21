-- Step 34b-3c-2: automatic cancel of unpacked paid delivery orders.
-- Additive only. Do not apply from the app; apply in the usual migration path.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS auto_cancel_warned_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS auto_cancelled_at timestamptz NULL;
