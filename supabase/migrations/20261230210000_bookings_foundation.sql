-- Step 59a: bookable services foundation (single diary, one provider per booking).
-- Additive and idempotent. Do not apply from the app; apply after review.
-- Buffer after a service is baked into bookings.ends_at when the booking is created
-- (ends_at = starts_at + duration_minutes + buffer_minutes). The exclusion
-- constraint then treats the occupied block, not just the customer-facing duration.

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- Shop booking settings
-- Timezone names are validated in application code. A CHECK against
-- pg_timezone_names cannot be used: CHECK constraints may not subquery.
-- ---------------------------------------------------------------------------

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Europe/London';

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS booking_min_notice_minutes integer NOT NULL DEFAULT 120;

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS booking_max_advance_days integer NOT NULL DEFAULT 60;

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS booking_slot_step_minutes integer NOT NULL DEFAULT 15;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_booking_min_notice_minutes_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_booking_min_notice_minutes_check
      CHECK (booking_min_notice_minutes >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_booking_max_advance_days_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_booking_max_advance_days_check
      CHECK (booking_max_advance_days >= 1 AND booking_max_advance_days <= 365);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_booking_slot_step_minutes_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_booking_slot_step_minutes_check
      CHECK (booking_slot_step_minutes IN (5, 10, 15, 20, 30, 60));
  END IF;
END $$;

COMMENT ON COLUMN public.businesses.timezone IS
  'IANA timezone for this shop diary, e.g. Europe/London. Validated in application code.';
COMMENT ON COLUMN public.businesses.booking_min_notice_minutes IS
  'Buyers cannot book a slot that starts sooner than this many minutes from now.';
COMMENT ON COLUMN public.businesses.booking_max_advance_days IS
  'Buyers cannot book a local date further ahead than this many days.';
COMMENT ON COLUMN public.businesses.booking_slot_step_minutes IS
  'Slot starts align to this step, counted from each opening-hours interval start.';

-- ---------------------------------------------------------------------------
-- providers: one person/chair/bay that takes one booking at a time
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.providers (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 80),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz NULL
);

CREATE INDEX IF NOT EXISTS providers_business_id_idx
  ON public.providers (business_id);

COMMENT ON TABLE public.providers IS
  'A diary resource that takes one booking at a time. Launch shops get one default provider named Main.';

-- One-off backfill: every existing shop gets a default provider named Main.
INSERT INTO public.providers (business_id, name, active, sort_order)
SELECT b.id, 'Main', true, 0
FROM public.businesses b
WHERE NOT EXISTS (
  SELECT 1
  FROM public.providers p
  WHERE p.business_id = b.id
    AND p.deleted_at IS NULL
);

-- ---------------------------------------------------------------------------
-- services
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.services (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (char_length(name) >= 1 AND char_length(name) <= 80),
  description text NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  duration_minutes integer NOT NULL CHECK (duration_minutes >= 5 AND duration_minutes <= 720),
  buffer_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_minutes >= 0 AND buffer_minutes <= 240),
  price_pence integer NOT NULL CHECK (price_pence >= 0),
  payment_mode text NOT NULL DEFAULT 'deposit' CHECK (payment_mode IN ('full', 'deposit')),
  deposit_type text NOT NULL DEFAULT 'percent' CHECK (deposit_type IN ('fixed', 'percent')),
  deposit_value integer NOT NULL DEFAULT 30,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz NULL,
  CONSTRAINT services_deposit_value_check CHECK (
    (
      price_pence = 0
      AND payment_mode = 'full'
      AND deposit_value = 0
    )
    OR (
      price_pence > 0
      AND (
        (deposit_type = 'percent' AND deposit_value >= 1 AND deposit_value <= 100)
        OR (deposit_type = 'fixed' AND deposit_value >= 1)
      )
    )
  )
);

CREATE INDEX IF NOT EXISTS services_business_id_idx
  ON public.services (business_id);

COMMENT ON TABLE public.services IS
  'Bookable services. A free service (price_pence = 0) must use payment_mode full and deposit_value 0.';

-- ---------------------------------------------------------------------------
-- opening_hours: weekday 0 = Monday … 6 = Sunday. Split days are multiple rows.
-- Overlap on the same provider and weekday is rejected. Back-to-back is allowed.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.opening_hours (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  provider_id uuid NOT NULL REFERENCES public.providers (id) ON DELETE RESTRICT,
  weekday smallint NOT NULL CHECK (weekday >= 0 AND weekday <= 6),
  opens time NOT NULL,
  closes time NOT NULL,
  CONSTRAINT opening_hours_closes_after_opens CHECK (closes > opens)
);

CREATE INDEX IF NOT EXISTS opening_hours_provider_weekday_idx
  ON public.opening_hours (provider_id, weekday);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'opening_hours_no_overlap'
      AND conrelid = 'public.opening_hours'::regclass
  ) THEN
    ALTER TABLE public.opening_hours
      ADD CONSTRAINT opening_hours_no_overlap
      EXCLUDE USING gist (
        provider_id WITH =,
        weekday WITH =,
        int4range(
          (EXTRACT(HOUR FROM opens) * 60 + EXTRACT(MINUTE FROM opens))::integer,
          (EXTRACT(HOUR FROM closes) * 60 + EXTRACT(MINUTE FROM closes))::integer,
          '[)'
        ) WITH &&
      );
  END IF;
END $$;

COMMENT ON TABLE public.opening_hours IS
  'Local opening intervals. weekday 0 = Monday. closes must be after opens on the same day.';

-- ---------------------------------------------------------------------------
-- time_off: provider_id NULL means the whole shop
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.time_off (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  provider_id uuid NULL REFERENCES public.providers (id) ON DELETE RESTRICT,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text NULL CHECK (reason IS NULL OR char_length(reason) <= 120),
  CONSTRAINT time_off_ends_after_starts CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS time_off_business_starts_idx
  ON public.time_off (business_id, starts_at);

-- ---------------------------------------------------------------------------
-- bookings
-- ends_at includes the service buffer so the exclusion range is the occupied block.
-- completed also blocks: a finished visit still occupied that chair for that
-- interval, and marking complete early must not free a slot that is still in use.
-- cancelled, expired and no_show free the slot.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.bookings (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  provider_id uuid NOT NULL REFERENCES public.providers (id) ON DELETE RESTRICT,
  service_id uuid NOT NULL REFERENCES public.services (id) ON DELETE RESTRICT,
  customer_id uuid NULL REFERENCES public.customers (id) ON DELETE SET NULL,
  buyer_name text NULL,
  buyer_phone_e164 text NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'confirmed', 'completed', 'cancelled', 'no_show', 'expired')),
  price_pence_snapshot integer NOT NULL CHECK (price_pence_snapshot >= 0),
  payment_mode_snapshot text NOT NULL CHECK (payment_mode_snapshot IN ('full', 'deposit')),
  deposit_pence_snapshot integer NOT NULL CHECK (deposit_pence_snapshot >= 0),
  paid_pence integer NOT NULL DEFAULT 0 CHECK (paid_pence >= 0),
  booking_ref text NOT NULL UNIQUE,
  hold_expires_at timestamptz NULL,
  stripe_checkout_session_id text NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bookings_ends_after_starts CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS bookings_business_starts_idx
  ON public.bookings (business_id, starts_at);
CREATE INDEX IF NOT EXISTS bookings_provider_starts_idx
  ON public.bookings (provider_id, starts_at);
CREATE INDEX IF NOT EXISTS bookings_booking_ref_idx
  ON public.bookings (booking_ref);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_no_double_booking'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_no_double_booking
      EXCLUDE USING gist (
        provider_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      )
      WHERE (status IN ('pending_payment', 'confirmed', 'completed'));
  END IF;
END $$;

COMMENT ON TABLE public.bookings IS
  'One booking occupies one provider from starts_at until ends_at. ends_at includes the service buffer.';
COMMENT ON COLUMN public.bookings.ends_at IS
  'Occupied-block end: starts_at + duration_minutes + buffer_minutes, stored at creation.';
COMMENT ON COLUMN public.bookings.deposit_pence_snapshot IS
  'Amount due now at booking time: the full price or the deposit.';
COMMENT ON COLUMN public.bookings.booking_ref IS
  'Short human code, same style as orders.order_ref.';

-- ---------------------------------------------------------------------------
-- customers: optional per-customer payment override
-- ---------------------------------------------------------------------------

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS booking_payment_override text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'customers_booking_payment_override_check'
      AND conrelid = 'public.customers'::regclass
  ) THEN
    ALTER TABLE public.customers
      ADD CONSTRAINT customers_booking_payment_override_check
      CHECK (
        booking_payment_override IS NULL
        OR booking_payment_override IN ('full', 'deposit')
      );
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS set_services_updated_at ON public.services;
CREATE TRIGGER set_services_updated_at
  BEFORE UPDATE ON public.services
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_bookings_updated_at ON public.bookings;
CREATE TRIGGER set_bookings_updated_at
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: owner of the business only. No anon access.
-- Public storefront reads will come later through explicit server code.
-- Bookings: sellers SELECT their rows and may UPDATE only status and notes.
-- Other booking writes go through service_role / server code.
-- ---------------------------------------------------------------------------

ALTER TABLE public.providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opening_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.time_off ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.providers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.services FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.opening_hours FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.time_off FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.bookings FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.providers TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.services TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.opening_hours TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.time_off TO authenticated;
GRANT SELECT ON TABLE public.bookings TO authenticated;
GRANT UPDATE (status, notes) ON TABLE public.bookings TO authenticated;

GRANT ALL ON TABLE public.providers TO service_role;
GRANT ALL ON TABLE public.services TO service_role;
GRANT ALL ON TABLE public.opening_hours TO service_role;
GRANT ALL ON TABLE public.time_off TO service_role;
GRANT ALL ON TABLE public.bookings TO service_role;

DROP POLICY IF EXISTS providers_select_own ON public.providers;
CREATE POLICY providers_select_own ON public.providers
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS providers_insert_own ON public.providers;
CREATE POLICY providers_insert_own ON public.providers
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS providers_update_own ON public.providers;
CREATE POLICY providers_update_own ON public.providers
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS services_select_own ON public.services;
CREATE POLICY services_select_own ON public.services
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS services_insert_own ON public.services;
CREATE POLICY services_insert_own ON public.services
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS services_update_own ON public.services;
CREATE POLICY services_update_own ON public.services
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS opening_hours_select_own ON public.opening_hours;
CREATE POLICY opening_hours_select_own ON public.opening_hours
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS opening_hours_insert_own ON public.opening_hours;
CREATE POLICY opening_hours_insert_own ON public.opening_hours
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS opening_hours_update_own ON public.opening_hours;
CREATE POLICY opening_hours_update_own ON public.opening_hours
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS time_off_select_own ON public.time_off;
CREATE POLICY time_off_select_own ON public.time_off
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS time_off_insert_own ON public.time_off;
CREATE POLICY time_off_insert_own ON public.time_off
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS time_off_update_own ON public.time_off;
CREATE POLICY time_off_update_own ON public.time_off
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS bookings_select_own ON public.bookings;
CREATE POLICY bookings_select_own ON public.bookings
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS bookings_update_own ON public.bookings;
CREATE POLICY bookings_update_own ON public.bookings
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );
