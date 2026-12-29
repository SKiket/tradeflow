-- Step 55b: unguessable token for buyer tracking and return-slip links.
-- gen_random_bytes is VOLATILE, so Postgres evaluates the default once per
-- existing row while rewriting the table. No separate backfill is needed.
-- pgcrypto lives in the extensions schema on this project.
-- Additive only. Do not apply from the app; apply after review.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS tracking_token text NOT NULL
  DEFAULT encode(extensions.gen_random_bytes(16), 'hex');

CREATE UNIQUE INDEX IF NOT EXISTS orders_tracking_token_uidx
  ON public.orders (tracking_token);

COMMENT ON COLUMN public.orders.tracking_token IS
  'Random 32-hex secret required on buyer tracking and return-slip links.';
