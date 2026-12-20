-- Step 34b-1: packed marker + seller-confirmed parcels. Additive only.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS packed_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS packed_parcels jsonb NULL;

COMMENT ON COLUMN public.orders.packed_at IS
  'When the seller marked this delivery order packed. Status stays PAID until dispatch.';

COMMENT ON COLUMN public.orders.packed_parcels IS
  'Seller-confirmed parcels: array of {size, weightGrams, units?}.';
