-- Step 34a-2: optional Next day delivery. Additive only.

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS next_day_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.businesses.next_day_enabled IS
  'Seller offers Next day delivery. Default off.';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_service text NOT NULL DEFAULT 'standard';

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_delivery_service_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_service_check
  CHECK (delivery_service IN ('standard', 'next_day'));

COMMENT ON COLUMN public.orders.delivery_service IS
  'Chosen delivery service: standard or next_day. Collect orders stay standard.';
