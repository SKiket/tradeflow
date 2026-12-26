-- Stale PENDING_CONFIRMATION draft prompt (ADD vs NEW).
-- Additive only. Do not apply from the app; apply in the usual migration path.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS stale_prompt_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS stale_prompt_parse jsonb NULL;
