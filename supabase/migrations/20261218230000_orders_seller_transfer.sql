-- Step 32b: fixed seller transfer amount (goods − fee − free-delivery courier).
-- Additive only. Null = legacy order (pre-32b refund path).

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS seller_transfer_pence integer NULL;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_seller_transfer_pence_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_seller_transfer_pence_check
  CHECK (seller_transfer_pence IS NULL OR seller_transfer_pence >= 0);

COMMENT ON COLUMN public.orders.seller_transfer_pence IS
  'Pence transferred to the connected account at Checkout (transfer_data.amount). Null = legacy order created before Step 32b.';
