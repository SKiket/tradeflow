-- Quiet 24h expiry for PENDING_CONFIRMATION drafts, plus a one-time
-- "last time" line when the buyer returns within 7 days.
-- Additive only. Do not apply from the app; apply in the usual migration path.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS draft_expired_at timestamptz NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS draft_last_time_shown_at timestamptz NULL;
