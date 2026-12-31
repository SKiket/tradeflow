-- Step 61: events and tickets.
-- Additive and idempotent. Do not apply from the app; apply after review.
-- No data backfill. No cron, heartbeat, or secret changes.
-- Holds expire lazily: a held ticket counts against capacity only while its
-- parent order hold_expires_at is still in the future.

-- ---------------------------------------------------------------------------
-- Shop refund cutoff for events
-- ---------------------------------------------------------------------------

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS event_refund_cutoff_hours integer NOT NULL DEFAULT 48;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_event_refund_cutoff_hours_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_event_refund_cutoff_hours_check
      CHECK (event_refund_cutoff_hours IN (0, 24, 48, 72, 168));
  END IF;
END $$;

COMMENT ON COLUMN public.businesses.event_refund_cutoff_hours IS
  'Hours before event starts_at when a buyer may still get a ticket refund. 0 means no buyer refund window.';

-- ---------------------------------------------------------------------------
-- events
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.events (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) >= 1 AND char_length(title) <= 120),
  description text NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  venue text NULL CHECK (venue IS NULL OR char_length(venue) <= 200),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published', 'cancelled')),
  cancelled_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_ends_after_starts CHECK (ends_at IS NULL OR ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS events_business_starts_idx
  ON public.events (business_id, starts_at);

COMMENT ON TABLE public.events IS
  'A shop event. Tickets are sold only while status is published and starts_at is still in the future. Cancelled events are kept; rows are not deleted.';

-- ---------------------------------------------------------------------------
-- ticket_types
-- business_id is denormalised for RLS and kept in sync with the parent event.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ticket_types (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  event_id uuid NOT NULL REFERENCES public.events (id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 80),
  price_pence integer NOT NULL CHECK (price_pence >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  max_per_order integer NOT NULL DEFAULT 6
    CHECK (max_per_order >= 1 AND max_per_order <= 10),
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ticket_types_event_id_idx
  ON public.ticket_types (event_id);
CREATE INDEX IF NOT EXISTS ticket_types_business_id_idx
  ON public.ticket_types (business_id);

COMMENT ON TABLE public.ticket_types IS
  'A priced ticket kind for one event. quantity is the capacity. Remaining seats = quantity minus tickets with status valid or checked_in, minus held tickets whose parent order hold has not expired.';
COMMENT ON COLUMN public.ticket_types.business_id IS
  'Copied from the parent event so RLS can use the same owner check as other shop tables.';
COMMENT ON COLUMN public.ticket_types.quantity IS
  'Maximum seats of this type. Capacity counts valid, checked_in, and unexpired held tickets.';

CREATE OR REPLACE FUNCTION public.ticket_types_sync_business_id()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_business_id uuid;
BEGIN
  SELECT e.business_id
    INTO v_business_id
    FROM public.events AS e
   WHERE e.id = NEW.event_id;

  IF v_business_id IS NULL THEN
    RAISE EXCEPTION 'event_closed';
  END IF;

  NEW.business_id := v_business_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ticket_types_sync_business_id ON public.ticket_types;
CREATE TRIGGER ticket_types_sync_business_id
  BEFORE INSERT OR UPDATE OF event_id, business_id ON public.ticket_types
  FOR EACH ROW EXECUTE FUNCTION public.ticket_types_sync_business_id();

-- ---------------------------------------------------------------------------
-- ticket_orders: one purchase = one order
-- Free tickets go straight to status free (no Stripe).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ticket_orders (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.events (id) ON DELETE CASCADE,
  ref text NOT NULL UNIQUE,
  buyer_name text NOT NULL CHECK (char_length(buyer_name) >= 1 AND char_length(buyer_name) <= 80),
  buyer_phone_e164 text NOT NULL,
  buyer_email text NULL CHECK (buyer_email IS NULL OR char_length(buyer_email) <= 200),
  buyer_lang text NOT NULL DEFAULT 'en' CHECK (buyer_lang IN ('en', 'fr')),
  status text NOT NULL DEFAULT 'held'
    CHECK (status IN ('held', 'paid', 'free', 'expired', 'cancelled', 'refunded', 'part_refunded')),
  total_pence integer NOT NULL DEFAULT 0 CHECK (total_pence >= 0),
  platform_fee_pence integer NOT NULL DEFAULT 0 CHECK (platform_fee_pence >= 0),
  stripe_checkout_session_id text NULL,
  stripe_payment_intent_id text NULL,
  hold_expires_at timestamptz NULL,
  paid_at timestamptz NULL,
  refunded_pence integer NOT NULL DEFAULT 0 CHECK (refunded_pence >= 0),
  refund_status text NOT NULL DEFAULT 'none'
    CHECK (refund_status IN ('none', 'pending', 'done', 'failed')),
  refund_failed_reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_orders_ref_format CHECK (ref ~ '^TO-[0-9A-F]{8}$')
);

CREATE INDEX IF NOT EXISTS ticket_orders_business_id_idx
  ON public.ticket_orders (business_id);
CREATE INDEX IF NOT EXISTS ticket_orders_event_id_idx
  ON public.ticket_orders (event_id);

COMMENT ON TABLE public.ticket_orders IS
  'One ticket purchase. Status held occupies capacity until hold_expires_at. Free orders skip Stripe and use status free.';
COMMENT ON COLUMN public.ticket_orders.hold_expires_at IS
  'Held tickets count against capacity only while this timestamp is still in the future.';
COMMENT ON COLUMN public.ticket_orders.refund_status IS
  'none | pending | done | failed. Same refund stamps as bookings.';

-- ---------------------------------------------------------------------------
-- tickets: one row per person/seat
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.tickets (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  ticket_order_id uuid NOT NULL REFERENCES public.ticket_orders (id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES public.events (id) ON DELETE CASCADE,
  ticket_type_id uuid NOT NULL REFERENCES public.ticket_types (id) ON DELETE RESTRICT,
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE CASCADE,
  ref text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'held'
    CHECK (status IN ('held', 'valid', 'checked_in', 'cancelled', 'refunded')),
  holder_name text NOT NULL CHECK (char_length(holder_name) >= 1 AND char_length(holder_name) <= 80),
  holder_phone_e164 text NULL,
  holder_lang text NOT NULL DEFAULT 'en' CHECK (holder_lang IN ('en', 'fr')),
  access_token_version integer NOT NULL DEFAULT 1 CHECK (access_token_version >= 1),
  transfer_count integer NOT NULL DEFAULT 0 CHECK (transfer_count >= 0 AND transfer_count <= 5),
  checked_in_at timestamptz NULL,
  checked_in_by uuid NULL,
  cancelled_at timestamptz NULL,
  refunded_pence integer NOT NULL DEFAULT 0 CHECK (refunded_pence >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tickets_ref_format CHECK (ref ~ '^TK-[0-9A-F]{8}$')
);

CREATE INDEX IF NOT EXISTS tickets_event_status_idx
  ON public.tickets (event_id, status);
CREATE INDEX IF NOT EXISTS tickets_ticket_order_id_idx
  ON public.tickets (ticket_order_id);
CREATE INDEX IF NOT EXISTS tickets_holder_phone_idx
  ON public.tickets (holder_phone_e164);
CREATE INDEX IF NOT EXISTS tickets_ticket_type_id_idx
  ON public.tickets (ticket_type_id);

COMMENT ON TABLE public.tickets IS
  'One seat. Capacity counts status valid and checked_in, plus held rows whose parent order hold_expires_at is still in the future. Transfer increments access_token_version so old links and QR codes die.';
COMMENT ON COLUMN public.tickets.access_token_version IS
  'Starts at 1. Incremented on each transfer so previous buyer links stop working.';

-- ---------------------------------------------------------------------------
-- ticket_transfers: audit of holder changes
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ticket_transfers (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  ticket_id uuid NOT NULL REFERENCES public.tickets (id) ON DELETE CASCADE,
  from_name text NOT NULL,
  from_phone_e164 text NULL,
  to_name text NOT NULL,
  to_phone_e164 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ticket_transfers_ticket_id_idx
  ON public.ticket_transfers (ticket_id);

COMMENT ON TABLE public.ticket_transfers IS
  'Audit row written when a valid ticket is transferred to a new holder.';

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS set_events_updated_at ON public.events;
CREATE TRIGGER set_events_updated_at
  BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_ticket_types_updated_at ON public.ticket_types;
CREATE TRIGGER set_ticket_types_updated_at
  BEFORE UPDATE ON public.ticket_types
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_ticket_orders_updated_at ON public.ticket_orders;
CREATE TRIGGER set_ticket_orders_updated_at
  BEFORE UPDATE ON public.ticket_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_tickets_updated_at ON public.tickets;
CREATE TRIGGER set_tickets_updated_at
  BEFORE UPDATE ON public.tickets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Capacity helper (not granted to API roles). Same rule as the table comments:
-- occupied = valid + checked_in + held whose parent hold_expires_at > now().
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ticket_type_occupied(p_ticket_type_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT count(*)::integer
  FROM public.tickets AS t
  JOIN public.ticket_orders AS o ON o.id = t.ticket_order_id
  WHERE t.ticket_type_id = p_ticket_type_id
    AND (
      t.status IN ('valid', 'checked_in')
      OR (
        t.status = 'held'
        AND o.hold_expires_at IS NOT NULL
        AND o.hold_expires_at > now()
      )
    );
$$;

COMMENT ON FUNCTION public.ticket_type_occupied(uuid) IS
  'Occupied seats for one ticket type: valid + checked_in + held rows whose parent order hold_expires_at is still in the future.';

REVOKE ALL ON FUNCTION public.ticket_type_occupied(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ticket_type_occupied(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ticket_type_occupied(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ticket_type_occupied(uuid) TO postgres;

-- ---------------------------------------------------------------------------
-- available_tickets: remaining seats per type for one event
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.available_tickets(p_event_id uuid)
RETURNS TABLE (ticket_type_id uuid, remaining integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    tt.id AS ticket_type_id,
    GREATEST(tt.quantity - public.ticket_type_occupied(tt.id), 0) AS remaining
  FROM public.ticket_types AS tt
  WHERE tt.event_id = p_event_id
    AND tt.archived_at IS NULL
  ORDER BY tt.sort_order ASC, tt.created_at ASC;
$$;

COMMENT ON FUNCTION public.available_tickets(uuid) IS
  'Remaining seats per unarchived ticket type. remaining = quantity - (valid + checked_in + unexpired held). service_role only.';

REVOKE ALL ON FUNCTION public.available_tickets(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.available_tickets(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.available_tickets(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.available_tickets(uuid) TO postgres;

-- ---------------------------------------------------------------------------
-- reserve_tickets: lock types, check capacity, insert held order + held tickets
-- Buyer fields are required so the held order can exist in the same transaction
-- as the held ticket rows (tickets.ticket_order_id is NOT NULL).
-- p_items: [{"ticket_type_id":"<uuid>","quantity":2}, ...]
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
            holder_lang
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
            v_lang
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

-- ---------------------------------------------------------------------------
-- transfer_ticket
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.transfer_ticket(
  p_ticket_id uuid,
  p_to_name text,
  p_to_phone text,
  p_to_lang text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ticket public.tickets%ROWTYPE;
  v_event public.events%ROWTYPE;
  v_name text;
  v_phone text;
  v_lang text;
  v_version integer;
BEGIN
  v_name := btrim(coalesce(p_to_name, ''));
  v_phone := btrim(coalesce(p_to_phone, ''));
  v_lang := lower(btrim(coalesce(p_to_lang, 'en')));
  IF v_name = '' OR char_length(v_name) > 80 OR v_phone = '' THEN
    RAISE EXCEPTION 'not_valid';
  END IF;
  IF v_lang NOT IN ('en', 'fr') THEN
    v_lang := 'en';
  END IF;

  SELECT *
    INTO v_ticket
    FROM public.tickets
   WHERE id = p_ticket_id
   FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'valid' THEN
    RAISE EXCEPTION 'not_valid';
  END IF;

  SELECT *
    INTO v_event
    FROM public.events
   WHERE id = v_ticket.event_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_event.status = 'cancelled'
     OR v_event.starts_at <= now() THEN
    RAISE EXCEPTION 'event_closed';
  END IF;

  IF v_ticket.transfer_count >= 5 THEN
    RAISE EXCEPTION 'transfer_limit';
  END IF;

  INSERT INTO public.ticket_transfers (
    ticket_id,
    from_name,
    from_phone_e164,
    to_name,
    to_phone_e164
  ) VALUES (
    v_ticket.id,
    v_ticket.holder_name,
    v_ticket.holder_phone_e164,
    v_name,
    v_phone
  );

  UPDATE public.tickets
     SET holder_name = v_name,
         holder_phone_e164 = v_phone,
         holder_lang = v_lang,
         access_token_version = access_token_version + 1,
         transfer_count = transfer_count + 1
   WHERE id = v_ticket.id
   RETURNING access_token_version INTO v_version;

  RETURN v_version;
END;
$$;

COMMENT ON FUNCTION public.transfer_ticket(uuid, text, text, text) IS
  'Move a valid ticket to a new holder before the event starts. Caps transfer_count at 5. Increments access_token_version. service_role only.';

REVOKE ALL ON FUNCTION public.transfer_ticket(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.transfer_ticket(uuid, text, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_ticket(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.transfer_ticket(uuid, text, text, text) TO postgres;

-- ---------------------------------------------------------------------------
-- check_in_ticket: authenticated owner, same ownership check as receive_stock
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.check_in_ticket(
  p_business_id uuid,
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

  IF NOT EXISTS (
    SELECT 1
      FROM public.businesses
     WHERE id = p_business_id
       AND owner_user_id = auth.uid()
  ) THEN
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

  IF v_ticket.business_id <> p_business_id THEN
    result := 'wrong_event_or_business';
    holder_name := NULL;
    ticket_type_name := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT tt.name
    INTO v_type_name
    FROM public.ticket_types AS tt
   WHERE tt.id = v_ticket.ticket_type_id;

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
         checked_in_by = p_user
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

COMMENT ON FUNCTION public.check_in_ticket(uuid, text, uuid) IS
  'Owner check-in: valid -> checked_in. Returns ok, already_checked_in, not_valid, wrong_event_or_business, or not_found, plus holder_name and ticket type name.';

REVOKE ALL ON FUNCTION public.check_in_ticket(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_in_ticket(uuid, text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- RLS: owner of the business only. No anon access. No authenticated DELETE.
-- Ticket orders, tickets, and transfers are seller-readable; writes go through
-- service_role / server code.
-- ---------------------------------------------------------------------------

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_transfers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ticket_types FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ticket_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.tickets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ticket_transfers FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.ticket_types TO authenticated;
GRANT SELECT ON TABLE public.ticket_orders TO authenticated;
GRANT SELECT ON TABLE public.tickets TO authenticated;
GRANT SELECT ON TABLE public.ticket_transfers TO authenticated;

GRANT ALL ON TABLE public.events TO service_role;
GRANT ALL ON TABLE public.ticket_types TO service_role;
GRANT ALL ON TABLE public.ticket_orders TO service_role;
GRANT ALL ON TABLE public.tickets TO service_role;
GRANT ALL ON TABLE public.ticket_transfers TO service_role;

DROP POLICY IF EXISTS events_select_own ON public.events;
CREATE POLICY events_select_own ON public.events
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS events_insert_own ON public.events;
CREATE POLICY events_insert_own ON public.events
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS events_update_own ON public.events;
CREATE POLICY events_update_own ON public.events
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS ticket_types_select_own ON public.ticket_types;
CREATE POLICY ticket_types_select_own ON public.ticket_types
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS ticket_types_insert_own ON public.ticket_types;
CREATE POLICY ticket_types_insert_own ON public.ticket_types
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS ticket_types_update_own ON public.ticket_types;
CREATE POLICY ticket_types_update_own ON public.ticket_types
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS ticket_orders_select_own ON public.ticket_orders;
CREATE POLICY ticket_orders_select_own ON public.ticket_orders
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS tickets_select_own ON public.tickets;
CREATE POLICY tickets_select_own ON public.tickets
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS ticket_transfers_select_own ON public.ticket_transfers;
CREATE POLICY ticket_transfers_select_own ON public.ticket_transfers
  FOR SELECT TO authenticated
  USING (
    ticket_id IN (
      SELECT t.id
        FROM public.tickets AS t
       WHERE t.business_id IN (
         SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
       )
    )
  );
