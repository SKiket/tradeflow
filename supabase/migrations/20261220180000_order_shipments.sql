-- Step 34b-2a: one shipment row per packed parcel. Additive only.

CREATE TABLE IF NOT EXISTS public.order_shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders (id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  parcel_index smallint NOT NULL CHECK (parcel_index >= 0),
  size_class text NOT NULL CHECK (size_class IN ('letter', 'small', 'medium', 'large')),
  weight_grams integer NOT NULL CHECK (weight_grams >= 1 AND weight_grams <= 30000),
  carrier text NOT NULL,
  service text NOT NULL,
  label_cost_pence integer NOT NULL CHECK (label_cost_pence >= 0),
  tracking_number text NOT NULL,
  label_url text NULL,
  qr_code_url text NULL,
  shippo_shipment_id text NULL,
  shippo_transaction_id text NULL,
  tracking_status text NULL,
  tracking_updated_at timestamptz NULL,
  delivered_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, parcel_index)
);

CREATE INDEX IF NOT EXISTS order_shipments_order_id_idx
  ON public.order_shipments (order_id);

CREATE INDEX IF NOT EXISTS order_shipments_tracking_number_idx
  ON public.order_shipments (tracking_number);

COMMENT ON TABLE public.order_shipments IS
  'One purchased label per packed parcel. Tracking columns are used from 34b-2b.';

ALTER TABLE public.order_shipments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_shipments FROM PUBLIC;
REVOKE ALL ON TABLE public.order_shipments FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.order_shipments TO authenticated;
GRANT ALL ON TABLE public.order_shipments TO service_role;

DROP POLICY IF EXISTS order_shipments_select ON public.order_shipments;
CREATE POLICY order_shipments_select ON public.order_shipments
  FOR SELECT TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS order_shipments_insert ON public.order_shipments;
CREATE POLICY order_shipments_insert ON public.order_shipments
  FOR INSERT TO authenticated
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS order_shipments_update ON public.order_shipments;
CREATE POLICY order_shipments_update ON public.order_shipments
  FOR UPDATE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  )
  WITH CHECK (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS order_shipments_delete ON public.order_shipments;
CREATE POLICY order_shipments_delete ON public.order_shipments
  FOR DELETE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );
