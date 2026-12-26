-- One quiet-draft WhatsApp nudge inside the free 24h service window.
-- Additive only. Do not apply from the app; apply in the usual migration path.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS draft_nudge_sent_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS draft_nudge_attempts integer NOT NULL DEFAULT 0;
