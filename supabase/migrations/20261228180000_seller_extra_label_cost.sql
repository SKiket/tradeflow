-- Bigger-package labels: extra courier cost above Copalla's allowance is
-- deducted from the seller transfer. Additive only. Do not apply from the app.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS seller_extra_label_cost_pence integer NOT NULL DEFAULT 0;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS seller_extra_recovered_pence integer NOT NULL DEFAULT 0;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS seller_extra_recovery_error text NULL;

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_seller_extra_label_cost_pence_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_seller_extra_label_cost_pence_check
  CHECK (seller_extra_label_cost_pence >= 0);

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_seller_extra_recovered_pence_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_seller_extra_recovered_pence_check
  CHECK (seller_extra_recovered_pence >= 0);

COMMENT ON COLUMN public.orders.seller_extra_label_cost_pence IS
  'Pence of label cost above the quoted courier cost plus the overspend cushion, charged to the seller.';
COMMENT ON COLUMN public.orders.seller_extra_recovered_pence IS
  'Pence actually reversed from the seller transfer for the extra label cost.';
COMMENT ON COLUMN public.orders.seller_extra_recovery_error IS
  'Set when the extra label cost could not be fully reversed from the seller transfer.';
