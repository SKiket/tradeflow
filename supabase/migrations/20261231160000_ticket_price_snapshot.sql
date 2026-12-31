-- Step 61 commit 3: snapshot the ticket type price on each ticket at reservation.
-- Additive only. Do not apply from the app; apply after review.
-- No backfill: no ticket rows exist yet. DEFAULT 0 only makes ADD COLUMN safe
-- on an empty table.

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS price_pence integer NOT NULL DEFAULT 0
  CHECK (price_pence >= 0);

COMMENT ON COLUMN public.tickets.price_pence IS
  'Ticket type price in pence at the moment of reservation. Refunds use this, never the current ticket_types price.';

-- ---------------------------------------------------------------------------
-- reserve_tickets: same signature, grants and behaviour as
-- 20261231140000_events_tickets.sql, except each inserted ticket writes
-- price_pence from the locked ticket type at reservation time.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_tickets(
  p_event_id uuid,
  p_items jsonb,
  p_buyer_name text,
  p_buyer_phone_e164 text,
  p_buyer_lang text DEFAULT 'en',
  p_buyer_email text DEFAULT NULL,
  p_hold_minutes integer DEFAULT 30
)
RETURNS TABLE (
  ticket_order_id uuid,
  order_ref text,
  ticket_ids uuid[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event public.events%ROWTYPE;
  v_item jsonb;
  v_type_id uuid;
  v_qty integer;
  v_type public.ticket_types%ROWTYPE;
  v_needed jsonb := '{}'::jsonb;
  v_key text;
  v_occupied integer;
  v_total_pence integer := 0;
  v_order_id uuid;
  v_order_ref text;
  v_ticket_id uuid;
  v_ticket_ids uuid[] := ARRAY[]::uuid[];
  v_hold_minutes integer;
  v_lang text;
  v_name text;
  v_phone text;
  v_email text;
  v_i integer;
  v_attempt integer;
  v_price_pence integer;
BEGIN
  v_name := btrim(coalesce(p_buyer_name, ''));
  v_phone := btrim(coalesce(p_buyer_phone_e164, ''));
  v_email := nullif(btrim(coalesce(p_buyer_email, '')), '');
  v_lang := lower(btrim(coalesce(p_buyer_lang, 'en')));
  v_hold_minutes := coalesce(p_hold_minutes, 30);

  IF v_name = '' OR char_length(v_name) > 80 OR v_phone = '' THEN
    RAISE EXCEPTION 'invalid_buyer';
  END IF;
  IF v_lang NOT IN ('en', 'fr') THEN
    v_lang := 'en';
  END IF;
  IF v_hold_minutes < 1 OR v_hold_minutes > 120 THEN
    v_hold_minutes := 30;
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) < 1 THEN
    RAISE EXCEPTION 'too_many';
  END IF;

  SELECT *
    INTO v_event
    FROM public.events
   WHERE id = p_event_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_event.status <> 'published'
     OR v_event.starts_at <= now() THEN
    RAISE EXCEPTION 'event_closed';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    BEGIN
      v_type_id := (v_item ->> 'ticket_type_id')::uuid;
      v_qty := (v_item ->> 'quantity')::integer;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'too_many';
    END;
    IF v_type_id IS NULL OR v_qty IS NULL OR v_qty < 1 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    v_key := v_type_id::text;
    v_needed := jsonb_set(
      v_needed,
      ARRAY[v_key],
      to_jsonb(coalesce((v_needed ->> v_key)::integer, 0) + v_qty),
      true
    );
  END LOOP;

  -- Lock types in id order so concurrent reservations cannot deadlock.
  FOR v_key IN SELECT jsonb_object_keys(v_needed) ORDER BY 1
  LOOP
    v_type_id := v_key::uuid;
    v_qty := (v_needed ->> v_key)::integer;

    SELECT *
      INTO v_type
      FROM public.ticket_types
     WHERE id = v_type_id
     FOR UPDATE;

    IF NOT FOUND
       OR v_type.event_id <> p_event_id
       OR v_type.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'sold_out';
    END IF;

    IF v_qty > v_type.max_per_order THEN
      RAISE EXCEPTION 'too_many';
    END IF;

    v_occupied := public.ticket_type_occupied(v_type.id);
    IF v_occupied + v_qty > v_type.quantity THEN
      RAISE EXCEPTION 'sold_out';
    END IF;

    v_total_pence := v_total_pence + (v_type.price_pence * v_qty);
  END LOOP;

  v_order_id := extensions.uuid_generate_v4();
  FOR v_attempt IN 1..8 LOOP
    v_order_ref := 'TO-' || upper(encode(extensions.gen_random_bytes(4), 'hex'));
    BEGIN
      INSERT INTO public.ticket_orders (
        id,
        business_id,
        event_id,
        ref,
        buyer_name,
        buyer_phone_e164,
        buyer_email,
        buyer_lang,
        status,
        total_pence,
        platform_fee_pence,
        hold_expires_at
      ) VALUES (
        v_order_id,
        v_event.business_id,
        v_event.id,
        v_order_ref,
        v_name,
        v_phone,
        v_email,
        v_lang,
        'held',
        v_total_pence,
        0,
        now() + make_interval(mins => v_hold_minutes)
      );
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt = 8 THEN
        RAISE;
      END IF;
    END;
  END LOOP;

  FOR v_key IN SELECT jsonb_object_keys(v_needed) ORDER BY 1
  LOOP
    v_type_id := v_key::uuid;
    v_qty := (v_needed ->> v_key)::integer;
    SELECT tt.price_pence
      INTO v_price_pence
      FROM public.ticket_types AS tt
     WHERE tt.id = v_type_id;
    FOR v_i IN 1..v_qty LOOP
      v_ticket_id := extensions.uuid_generate_v4();
      FOR v_attempt IN 1..8 LOOP
        BEGIN
          INSERT INTO public.tickets (
            id,
            ticket_order_id,
            event_id,
            ticket_type_id,
            business_id,
            ref,
            status,
            holder_name,
            holder_phone_e164,
            holder_lang,
            price_pence
          ) VALUES (
            v_ticket_id,
            v_order_id,
            v_event.id,
            v_type_id,
            v_event.business_id,
            'TK-' || upper(encode(extensions.gen_random_bytes(4), 'hex')),
            'held',
            v_name,
            v_phone,
            v_lang,
            v_price_pence
          );
          EXIT;
        EXCEPTION WHEN unique_violation THEN
          IF v_attempt = 8 THEN
            RAISE;
          END IF;
        END;
      END LOOP;
      v_ticket_ids := array_append(v_ticket_ids, v_ticket_id);
    END LOOP;
  END LOOP;

  ticket_order_id := v_order_id;
  order_ref := v_order_ref;
  ticket_ids := v_ticket_ids;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.reserve_tickets(uuid, jsonb, text, text, text, text, integer) IS
  'Atomically hold seats. Locks the event and ticket_types rows. Event must be published and starts_at > now(). Occupied = valid + checked_in + held with hold_expires_at > now(). Raises event_closed, too_many, or sold_out. Inserts one held ticket_order and held tickets. service_role only.';

REVOKE ALL ON FUNCTION public.reserve_tickets(uuid, jsonb, text, text, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reserve_tickets(uuid, jsonb, text, text, text, text, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_tickets(uuid, jsonb, text, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_tickets(uuid, jsonb, text, text, text, text, integer) TO postgres;
