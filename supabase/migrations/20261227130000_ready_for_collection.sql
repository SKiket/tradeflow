-- Collect-in-person: seller can tell the buyer the order is ready to collect.
-- Additive only. Do not apply from the app; apply in the usual migration path.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS ready_for_collection_at timestamptz NULL;
