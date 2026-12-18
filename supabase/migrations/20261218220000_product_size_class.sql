-- Step 32a: product package size class + Copalla delivery quote fields on orders.
-- Additive only. businesses.delivery_standard_pence is left in place but unused.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS size_class text NOT NULL DEFAULT 'small';

ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_size_class_check;
ALTER TABLE public.products
  ADD CONSTRAINT products_size_class_check
  CHECK (size_class IN ('letter', 'small', 'medium', 'large'));

COMMENT ON COLUMN public.products.size_class IS
  'Package size for Copalla delivery pricing: letter | small | medium | large.';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_size_class text NULL,
  ADD COLUMN IF NOT EXISTS delivery_courier_cost_pence integer NOT NULL DEFAULT 0;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_delivery_size_class_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_size_class_check
  CHECK (
    delivery_size_class IS NULL
    OR delivery_size_class IN ('letter', 'small', 'medium', 'large')
  );

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_delivery_courier_cost_pence_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_delivery_courier_cost_pence_check
  CHECK (delivery_courier_cost_pence >= 0);

COMMENT ON COLUMN public.orders.delivery_size_class IS
  'Largest product size_class when buyer chose delivery. Null for collect / unset.';
COMMENT ON COLUMN public.orders.delivery_courier_cost_pence IS
  'Courier cost in pence for the order size (recorded even when buyer fee is free). 0 for collect.';
