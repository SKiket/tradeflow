-- Step 62 commit 1: event-scoped door check-in, door-link switch, undo.
-- Additive and idempotent. Do not apply from the app; apply after review.
-- No data backfill. No cron, heartbeat, secret, or RLS changes.

BEGIN;

-- ---------------------------------------------------------------------------
-- events.door_link_version: 0 = door link off; >= 1 = on, and part of the token
-- ---------------------------------------------------------------------------

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS door_link_version integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'events_door_link_version_check'
      AND conrelid = 'public.events'::regclass
  ) THEN
    ALTER TABLE public.events
      ADD CONSTRAINT events_door_link_version_check
      CHECK (door_link_version >= 0);
  END IF;
END $$;

COMMENT ON COLUMN public.events.door_link_version IS
  '0 = staff door link disabled. >= 1 = enabled; the number is part of the signed door token, so incrementing it revokes every old door link.';

-- ---------------------------------------------------------------------------
-- tickets.checked_in_via: owner session or staff door link
-- ---------------------------------------------------------------------------

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS checked_in_via text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tickets_checked_in_via_check'
      AND conrelid = 'public.tickets'::regclass
  ) THEN
    ALTER TABLE public.tickets
      ADD CONSTRAINT tickets_checked_in_via_check
      CHECK (checked_in_via IS NULL OR checked_in_via IN ('owner', 'door'));
  END IF;
END $$;

COMMENT ON COLUMN public.tickets.checked_in_via IS
  'Who checked the ticket in: owner (signed-in shop session) or door (staff door link). NULL when not checked in.';

-- ---------------------------------------------------------------------------
-- check_in_ticket_for_event: signed-in owner, scoped to one event
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_in_ticket_for_event(
  p_event_id uuid,
  p_ref text,
  p_user uuid
)
RETURNS TABLE (
  result text,
  holder_name text,
  ticket_type_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ref text;
  v_event public.events%ROWTYPE;
  v_ticket public.tickets%ROWTYPE;
  v_type_name text;
  v_updated integer;
BEGIN
  IF auth.uid() IS NULL OR p_user IS NULL OR p_user <> auth.uid() THEN
    result := 'not_found';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT e.*
    INTO v_event
    FROM public.events AS e
    JOIN public.businesses AS b ON b.id = e.business_id
   WHERE e.id = p_event_id
     AND b.owner_user_id = auth.uid();

  IF NOT FOUND THEN
    result := 'wrong_event_or_business';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_ref := upper(btrim(coalesce(p_ref, '')));

  SELECT *
    INTO v_ticket
    FROM public.tickets
   WHERE ref = v_ref
   FOR UPDATE;

  IF NOT FOUND THEN
    result := 'not_found';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT tt.name
    INTO v_type_name
    FROM public.ticket_types AS tt
   WHERE tt.id = v_ticket.ticket_type_id;

  IF v_ticket.event_id <> p_event_id THEN
    result := 'wrong_event';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_event.status = 'cancelled' THEN
    result := 'event_cancelled';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_ticket.status = 'checked_in' THEN
    result := 'already_checked_in';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_ticket.status <> 'valid' THEN
    result := 'not_valid';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.tickets
     SET status = 'checked_in',
         checked_in_at = now(),
         checked_in_by = p_user,
         checked_in_via = 'owner'
   WHERE id = v_ticket.id
     AND status = 'valid';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    result := 'already_checked_in';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  result := 'ok';
  holder_name := v_ticket.holder_name;
  ticket_type_name := v_type_name;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.check_in_ticket_for_event(uuid, text, uuid) IS
  'Owner check-in for one event: valid -> checked_in. Returns ok, already_checked_in, not_valid, event_cancelled, wrong_event, wrong_event_or_business, or not_found, plus holder_name and ticket type name. authenticated + service_role.';

REVOKE ALL ON FUNCTION public.check_in_ticket_for_event(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.check_in_ticket_for_event(uuid, text, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.check_in_ticket_for_event(uuid, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_in_ticket_for_event(uuid, text, uuid) TO postgres;

-- ---------------------------------------------------------------------------
-- door_check_in_ticket: staff door link. App verifies the signed token first.
-- Never executable by anon or authenticated.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.door_check_in_ticket(
  p_event_id uuid,
  p_ref text
)
RETURNS TABLE (
  result text,
  holder_name text,
  ticket_type_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ref text;
  v_event public.events%ROWTYPE;
  v_ticket public.tickets%ROWTYPE;
  v_type_name text;
  v_updated integer;
BEGIN
  SELECT *
    INTO v_event
    FROM public.events
   WHERE id = p_event_id;

  IF NOT FOUND THEN
    result := 'wrong_event_or_business';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_event.door_link_version = 0 THEN
    result := 'door_disabled';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_ref := upper(btrim(coalesce(p_ref, '')));

  SELECT *
    INTO v_ticket
    FROM public.tickets
   WHERE ref = v_ref
   FOR UPDATE;

  IF NOT FOUND THEN
    result := 'not_found';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT tt.name
    INTO v_type_name
    FROM public.ticket_types AS tt
   WHERE tt.id = v_ticket.ticket_type_id;

  IF v_ticket.event_id <> p_event_id THEN
    result := 'wrong_event';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_event.status = 'cancelled' THEN
    result := 'event_cancelled';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_ticket.status = 'checked_in' THEN
    result := 'already_checked_in';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_ticket.status <> 'valid' THEN
    result := 'not_valid';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.tickets
     SET status = 'checked_in',
         checked_in_at = now(),
         checked_in_by = NULL,
         checked_in_via = 'door'
   WHERE id = v_ticket.id
     AND status = 'valid';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    result := 'already_checked_in';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  result := 'ok';
  holder_name := v_ticket.holder_name;
  ticket_type_name := v_type_name;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.door_check_in_ticket(uuid, text) IS
  'Staff door check-in for one event after the app has verified the signed door token. Returns ok, already_checked_in, not_valid, event_cancelled, wrong_event, wrong_event_or_business, not_found, or door_disabled. service_role and postgres only. Never executable by anon or authenticated.';

REVOKE ALL ON FUNCTION public.door_check_in_ticket(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.door_check_in_ticket(uuid, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.door_check_in_ticket(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.door_check_in_ticket(uuid, text) TO postgres;

-- ---------------------------------------------------------------------------
-- undo_check_in_ticket: owner only. checked_in -> valid.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.undo_check_in_ticket(
  p_event_id uuid,
  p_ref text,
  p_user uuid
)
RETURNS TABLE (
  result text,
  holder_name text,
  ticket_type_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ref text;
  v_event public.events%ROWTYPE;
  v_ticket public.tickets%ROWTYPE;
  v_type_name text;
  v_updated integer;
BEGIN
  IF auth.uid() IS NULL OR p_user IS NULL OR p_user <> auth.uid() THEN
    result := 'not_found';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT e.*
    INTO v_event
    FROM public.events AS e
    JOIN public.businesses AS b ON b.id = e.business_id
   WHERE e.id = p_event_id
     AND b.owner_user_id = auth.uid();

  IF NOT FOUND THEN
    result := 'wrong_event_or_business';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_ref := upper(btrim(coalesce(p_ref, '')));

  SELECT *
    INTO v_ticket
    FROM public.tickets
   WHERE ref = v_ref
   FOR UPDATE;

  IF NOT FOUND THEN
    result := 'not_found';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT tt.name
    INTO v_type_name
    FROM public.ticket_types AS tt
   WHERE tt.id = v_ticket.ticket_type_id;

  IF v_ticket.event_id <> p_event_id THEN
    result := 'wrong_event';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_ticket.status <> 'checked_in' THEN
    result := 'not_checked_in';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.tickets
     SET status = 'valid',
         checked_in_at = NULL,
         checked_in_by = NULL,
         checked_in_via = NULL
   WHERE id = v_ticket.id
     AND status = 'checked_in';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    result := 'not_checked_in';
    holder_name := v_ticket.holder_name;
    ticket_type_name := v_type_name;
    RETURN NEXT;
    RETURN;
  END IF;

  result := 'ok';
  holder_name := v_ticket.holder_name;
  ticket_type_name := v_type_name;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.undo_check_in_ticket(uuid, text, uuid) IS
  'Owner undo of a mistaken check-in for one event: checked_in -> valid, clearing checked_in_at, checked_in_by and checked_in_via. Returns ok, not_checked_in, wrong_event, not_found, or wrong_event_or_business. Does not change refunded or cancelled tickets. authenticated + service_role.';

REVOKE ALL ON FUNCTION public.undo_check_in_ticket(uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.undo_check_in_ticket(uuid, text, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.undo_check_in_ticket(uuid, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.undo_check_in_ticket(uuid, text, uuid) TO postgres;

-- ---------------------------------------------------------------------------
-- Old shop-wide check_in_ticket is not event-scoped. Keep it for service_role.
-- ---------------------------------------------------------------------------

REVOKE EXECUTE ON FUNCTION public.check_in_ticket(uuid, text, uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.check_in_ticket(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_in_ticket(uuid, text, uuid) TO postgres;

COMMENT ON FUNCTION public.check_in_ticket(uuid, text, uuid) IS
  'Superseded by check_in_ticket_for_event. Kept for service_role only: this function is shop-scoped, not event-scoped, so a ticket for another event of the same shop could be checked in. Not executable by authenticated.';

COMMIT;
