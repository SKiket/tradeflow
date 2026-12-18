-- Step 30a: per-shop delivery options + order delivery choice/fee.
-- Additive only. No new SECURITY DEFINER functions.

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS delivery_collect_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS delivery_standard_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS delivery_standard_pence integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_free_threshold_pence integer NULL;

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_delivery_standard_pence_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_delivery_standard_pence_check
  CHECK (delivery_standard_pence >= 0 AND delivery_standard_pence <= 10000);

ALTER TABLE public.businesses
  DROP CONSTRAINT IF EXISTS businesses_delivery_free_threshold_pence_check;
ALTER TABLE public.businesses
  ADD CONSTRAINT businesses_delivery_free_threshold_pence_check
  CHECK (
    delivery_free_threshold_pence IS NULL
    OR delivery_free_threshold_pence >= 0
  );

COMMENT ON COLUMN public.businesses.delivery_collect_enabled IS
  'When true, Stripe Checkout offers Collect in person at £0.';
COMMENT ON COLUMN public.businesses.delivery_standard_enabled IS
  'When true, Stripe Checkout offers Delivery at delivery_standard_pence (or free when threshold met).';
COMMENT ON COLUMN public.businesses.delivery_standard_pence IS
  'Standard delivery price in pence (0–10000). Platform fee is never charged on this amount.';
COMMENT ON COLUMN public.businesses.delivery_free_threshold_pence IS
  'Null = no free delivery. 0 = always free. Otherwise free when goods total_pence >= threshold.';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_method text NULL,
  ADD COLUMN IF NOT EXISTS delivery_fee_pence integer NOT NULL DEFAULT 0;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_delivery_method_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_method_check
  CHECK (
    delivery_method IS NULL
    OR delivery_method IN ('collect', 'delivery')
  );

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_delivery_fee_pence_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_fee_pence_check
  CHECK (delivery_fee_pence >= 0);

COMMENT ON COLUMN public.orders.delivery_method IS
  'Buyer choice from Stripe Checkout shipping_options: collect | delivery. Null when unpaid or paid outside platform.';
COMMENT ON COLUMN public.orders.delivery_fee_pence IS
  'Delivery amount charged at Checkout (pence). Not included in total_pence (goods). Not part of application fee base.';
