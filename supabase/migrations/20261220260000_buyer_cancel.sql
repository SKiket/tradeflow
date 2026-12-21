-- Step 34b-3c-1: buyer WhatsApp cancel of a late, unshipped order.
-- Additive only. Do not apply from the app; apply in the usual migration path.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancel_requested_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancelled_late_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS restocked_at timestamptz NULL;
