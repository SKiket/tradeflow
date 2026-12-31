-- Step 59e: quotes that become bookings after the customer accepts.
-- Additive and idempotent. Do not apply from the app; apply after review.
-- No cron, heartbeat, or secret changes. Expiry is lazy in application code.

-- ---------------------------------------------------------------------------
-- Shop default validity
-- ---------------------------------------------------------------------------

ALTER TABLE public.businesses
  ADD COLUMN IF NOT EXISTS quote_valid_days integer NOT NULL DEFAULT 14;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'businesses_quote_valid_days_check'
      AND conrelid = 'public.businesses'::regclass
  ) THEN
    ALTER TABLE public.businesses
      ADD CONSTRAINT businesses_quote_valid_days_check
      CHECK (quote_valid_days IN (7, 14, 30));
  END IF;
END $$;

COMMENT ON COLUMN public.businesses.quote_valid_days IS
  'Default number of days a sent quote stays valid: 7, 14 or 30.';

-- ---------------------------------------------------------------------------
-- quotes
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.quotes (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  customer_id uuid NULL REFERENCES public.customers (id) ON DELETE SET NULL,
  quote_ref text NOT NULL UNIQUE,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  replaces_quote_id uuid NULL REFERENCES public.quotes (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'booked', 'declined', 'expired', 'void', 'cancelled')),
  title text NOT NULL CHECK (char_length(title) >= 1 AND char_length(title) <= 80),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  duration_minutes integer NOT NULL CHECK (duration_minutes >= 5 AND duration_minutes <= 720),
  deposit_type text NOT NULL DEFAULT 'percent' CHECK (deposit_type IN ('none', 'fixed', 'percent')),
  deposit_value integer NOT NULL DEFAULT 30,
  total_pence integer NOT NULL DEFAULT 0 CHECK (total_pence >= 0),
  valid_until timestamptz NULL,
  buyer_name text NULL,
  buyer_phone_e164 text NULL,
  buyer_lang text NOT NULL DEFAULT 'en' CHECK (buyer_lang IN ('en', 'fr')),
  sent_at timestamptz NULL,
  accepted_at timestamptz NULL,
  declined_at timestamptz NULL,
  service_id uuid NULL REFERENCES public.services (id) ON DELETE SET NULL,
  booking_id uuid NULL REFERENCES public.bookings (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quotes_quote_ref_format CHECK (quote_ref ~ '^QT-[0-9A-F]{8}$'),
  CONSTRAINT quotes_deposit_value_check CHECK (
    (deposit_type = 'none' AND deposit_value = 0)
    OR (deposit_type = 'percent' AND deposit_value >= 1 AND deposit_value <= 100)
    OR (
      deposit_type = 'fixed'
      AND deposit_value >= 1
      AND deposit_value <= total_pence
    )
  )
);

CREATE INDEX IF NOT EXISTS quotes_business_status_idx
  ON public.quotes (business_id, status);

COMMENT ON TABLE public.quotes IS
  'A priced job. Accepting a sent quote creates a hidden service and uses the existing booking flow.';
COMMENT ON COLUMN public.quotes.quote_ref IS
  'Short human code: QT- plus 8 hex characters.';
COMMENT ON COLUMN public.quotes.total_pence IS
  'Stored sum of quote line totals, in integer pence. No VAT calculation.';
COMMENT ON COLUMN public.quotes.service_id IS
  'Hidden one-off service created when the customer accepts.';
COMMENT ON COLUMN public.quotes.booking_id IS
  'Booking created from this quote once it is confirmed.';

-- ---------------------------------------------------------------------------
-- quote_lines
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.quote_lines (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  quote_id uuid NOT NULL REFERENCES public.quotes (id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  description text NOT NULL CHECK (char_length(description) >= 1 AND char_length(description) <= 120),
  quantity integer NOT NULL CHECK (quantity >= 1 AND quantity <= 999),
  unit_price_pence integer NOT NULL CHECK (unit_price_pence >= 0),
  line_total_pence integer GENERATED ALWAYS AS (quantity * unit_price_pence) STORED,
  CONSTRAINT quote_lines_quote_position_unique UNIQUE (quote_id, position)
);

CREATE INDEX IF NOT EXISTS quote_lines_quote_id_idx
  ON public.quote_lines (quote_id);

COMMENT ON TABLE public.quote_lines IS
  'Priced rows on a quote. line_total_pence is quantity times unit_price_pence.';

-- ---------------------------------------------------------------------------
-- Hidden quote services and bookings that came from a quote
-- ---------------------------------------------------------------------------

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS quote_id uuid NULL;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS quote_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'services_quote_id_fkey'
      AND conrelid = 'public.services'::regclass
  ) THEN
    ALTER TABLE public.services
      ADD CONSTRAINT services_quote_id_fkey
      FOREIGN KEY (quote_id) REFERENCES public.quotes (id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bookings_quote_id_fkey'
      AND conrelid = 'public.bookings'::regclass
  ) THEN
    ALTER TABLE public.bookings
      ADD CONSTRAINT bookings_quote_id_fkey
      FOREIGN KEY (quote_id) REFERENCES public.quotes (id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS services_quote_id_idx
  ON public.services (quote_id)
  WHERE quote_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS bookings_quote_id_idx
  ON public.bookings (quote_id)
  WHERE quote_id IS NOT NULL;

COMMENT ON COLUMN public.services.quote_id IS
  'Set on the hidden one-off service created from a quote. Public booking lists must exclude these rows.';
COMMENT ON COLUMN public.bookings.quote_id IS
  'Set when the booking was created from an accepted quote.';

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------

DROP TRIGGER IF EXISTS set_quotes_updated_at ON public.quotes;
CREATE TRIGGER set_quotes_updated_at
  BEFORE UPDATE ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: owner of the business only. No anon access.
-- Buyer reads and writes go through server routes with a signed token.
-- ---------------------------------------------------------------------------

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_lines ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.quotes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.quote_lines FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE public.quotes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.quote_lines TO authenticated;

GRANT ALL ON TABLE public.quotes TO service_role;
GRANT ALL ON TABLE public.quote_lines TO service_role;

DROP POLICY IF EXISTS quotes_select_own ON public.quotes;
CREATE POLICY quotes_select_own ON public.quotes
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS quotes_insert_own ON public.quotes;
CREATE POLICY quotes_insert_own ON public.quotes
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS quotes_update_own ON public.quotes;
CREATE POLICY quotes_update_own ON public.quotes
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS quote_lines_select_own ON public.quote_lines;
CREATE POLICY quote_lines_select_own ON public.quote_lines
  FOR SELECT TO authenticated
  USING (
    quote_id IN (
      SELECT q.id
      FROM public.quotes q
      WHERE q.business_id IN (
        SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS quote_lines_insert_own ON public.quote_lines;
CREATE POLICY quote_lines_insert_own ON public.quote_lines
  FOR INSERT TO authenticated
  WITH CHECK (
    quote_id IN (
      SELECT q.id
      FROM public.quotes q
      WHERE q.business_id IN (
        SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS quote_lines_update_own ON public.quote_lines;
CREATE POLICY quote_lines_update_own ON public.quote_lines
  FOR UPDATE TO authenticated
  USING (
    quote_id IN (
      SELECT q.id
      FROM public.quotes q
      WHERE q.business_id IN (
        SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    quote_id IN (
      SELECT q.id
      FROM public.quotes q
      WHERE q.business_id IN (
        SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS quote_lines_delete_own ON public.quote_lines;
CREATE POLICY quote_lines_delete_own ON public.quote_lines
  FOR DELETE TO authenticated
  USING (
    quote_id IN (
      SELECT q.id
      FROM public.quotes q
      WHERE q.business_id IN (
        SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
      )
    )
  );
