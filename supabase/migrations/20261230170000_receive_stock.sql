-- Step 58a: receive stock with unit cost and keep a running average
-- cost per variant. Additive only. Do not apply from the app; apply after review.
-- Costs are integer pence as paid. NULL avg_cost_pence means "cost not set".

ALTER TABLE public.product_variants
  ADD COLUMN IF NOT EXISTS avg_cost_pence integer NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'product_variants_avg_cost_pence_check'
      AND conrelid = 'public.product_variants'::regclass
  ) THEN
    ALTER TABLE public.product_variants
      ADD CONSTRAINT product_variants_avg_cost_pence_check
      CHECK (avg_cost_pence IS NULL OR avg_cost_pence >= 0);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.stock_receipts (
  id uuid PRIMARY KEY DEFAULT extensions.uuid_generate_v4(),
  business_id uuid NOT NULL REFERENCES public.businesses (id) ON DELETE RESTRICT,
  variant_id uuid NOT NULL REFERENCES public.product_variants (id) ON DELETE RESTRICT,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_cost_pence integer NOT NULL CHECK (unit_cost_pence >= 0),
  supplier text NULL CHECK (supplier IS NULL OR char_length(supplier) <= 80),
  reference text NULL CHECK (reference IS NULL OR char_length(reference) <= 80),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stock_receipts_variant_created_idx
  ON public.stock_receipts (variant_id, created_at DESC);

ALTER TABLE public.stock_receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stock_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.stock_receipts TO authenticated;
GRANT ALL ON TABLE public.stock_receipts TO service_role;

DROP POLICY IF EXISTS stock_receipts_select_own ON public.stock_receipts;
CREATE POLICY stock_receipts_select_own
  ON public.stock_receipts
  FOR SELECT
  TO authenticated
  USING (
    business_id IN (
      SELECT id FROM public.businesses WHERE owner_user_id = auth.uid()
    )
  );

-- Allow reason 'purchase' while keeping every existing value.
ALTER TABLE public.inventory_movements
  DROP CONSTRAINT IF EXISTS inventory_movements_reason_check;

ALTER TABLE public.inventory_movements
  ADD CONSTRAINT inventory_movements_reason_check
  CHECK (reason IN (
    'sale',
    'restock_cancellation',
    'restock_return',
    'manual_adjustment',
    'initial',
    'other',
    'purchase'
  ));

CREATE OR REPLACE FUNCTION public.set_inventory_movement_context(
  p_reason TEXT DEFAULT NULL,
  p_order_id UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT;
BEGIN
  v_reason := lower(trim(coalesce(p_reason, '')));
  IF v_reason = '' THEN
    v_reason := 'other';
  END IF;
  IF v_reason NOT IN (
    'sale',
    'restock_cancellation',
    'restock_return',
    'manual_adjustment',
    'initial',
    'other',
    'purchase'
  ) THEN
    v_reason := 'other';
  END IF;
  PERFORM set_config('app.inventory_reason', v_reason, true);
  PERFORM set_config(
    'app.inventory_order_id',
    coalesce(p_order_id::text, ''),
    true
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.inventory_movements_from_variant_stock()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_change INTEGER;
  v_reason TEXT;
  v_order_id UUID;
  v_raw_order TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_change := coalesce(NEW.stock_quantity, 0);
  ELSE
    v_change := coalesce(NEW.stock_quantity, 0) - coalesce(OLD.stock_quantity, 0);
  END IF;

  IF v_change = 0 THEN
    RETURN NEW;
  END IF;

  v_reason := nullif(current_setting('app.inventory_reason', true), '');
  IF v_reason IS NULL OR v_reason = '' THEN
    IF TG_OP = 'INSERT' THEN
      v_reason := 'initial';
    ELSE
      v_reason := 'other';
    END IF;
  END IF;

  IF v_reason NOT IN (
    'sale',
    'restock_cancellation',
    'restock_return',
    'manual_adjustment',
    'initial',
    'other',
    'purchase'
  ) THEN
    v_reason := 'other';
  END IF;

  v_raw_order := nullif(current_setting('app.inventory_order_id', true), '');
  IF v_raw_order IS NOT NULL AND v_raw_order <> '' THEN
    BEGIN
      v_order_id := v_raw_order::uuid;
    EXCEPTION WHEN others THEN
      v_order_id := NULL;
    END;
  END IF;

  INSERT INTO public.inventory_movements (
    business_id,
    variant_id,
    change,
    stock_after,
    reason,
    order_id
  ) VALUES (
    NEW.business_id,
    NEW.id,
    v_change,
    coalesce(NEW.stock_quantity, 0),
    v_reason,
    v_order_id
  );

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.receive_stock(
  p_variant_id uuid,
  p_quantity integer,
  p_unit_cost_pence integer,
  p_supplier text DEFAULT NULL,
  p_reference text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_business_id uuid;
  v_old_qty integer;
  v_old_avg integer;
  v_base integer;
  v_new_qty integer;
  v_new_avg integer;
  v_supplier text;
  v_reference text;
BEGIN
  IF p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 100000
     OR p_unit_cost_pence IS NULL OR p_unit_cost_pence < 0 OR p_unit_cost_pence > 10000000 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  v_supplier := nullif(btrim(coalesce(p_supplier, '')), '');
  v_reference := nullif(btrim(coalesce(p_reference, '')), '');
  IF (v_supplier IS NOT NULL AND char_length(v_supplier) > 80)
     OR (v_reference IS NOT NULL AND char_length(v_reference) > 80) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT business_id, stock_quantity, avg_cost_pence
  INTO v_business_id, v_old_qty, v_old_avg
  FROM public.product_variants
  WHERE id = p_variant_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'variant_not_found';
  END IF;

  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.businesses
    WHERE id = v_business_id
      AND owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'not_allowed';
  END IF;

  v_base := GREATEST(coalesce(v_old_qty, 0), 0);
  IF v_old_avg IS NULL OR coalesce(v_old_qty, 0) <= 0 THEN
    v_new_avg := p_unit_cost_pence;
  ELSE
    v_new_avg := round(
      (v_base::numeric * v_old_avg::numeric + p_quantity::numeric * p_unit_cost_pence::numeric)
      / (v_base + p_quantity)::numeric
    )::integer;
  END IF;

  v_new_qty := coalesce(v_old_qty, 0) + p_quantity;

  PERFORM public.set_inventory_movement_context('purchase', NULL);

  UPDATE public.product_variants
  SET
    stock_quantity = v_new_qty,
    avg_cost_pence = v_new_avg,
    updated_at = now()
  WHERE id = p_variant_id;

  INSERT INTO public.stock_receipts (
    business_id,
    variant_id,
    quantity,
    unit_cost_pence,
    supplier,
    reference
  ) VALUES (
    v_business_id,
    p_variant_id,
    p_quantity,
    p_unit_cost_pence,
    v_supplier,
    v_reference
  );

  RETURN jsonb_build_object(
    'stock_after', v_new_qty,
    'avg_cost_pence', v_new_avg
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_opening_cost(
  p_variant_id uuid,
  p_unit_cost_pence integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_business_id uuid;
  v_avg integer;
BEGIN
  IF p_unit_cost_pence IS NULL OR p_unit_cost_pence < 0 OR p_unit_cost_pence > 10000000 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT business_id, avg_cost_pence
  INTO v_business_id, v_avg
  FROM public.product_variants
  WHERE id = p_variant_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'variant_not_found';
  END IF;

  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.businesses
    WHERE id = v_business_id
      AND owner_user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'not_allowed';
  END IF;

  IF v_avg IS NOT NULL THEN
    RAISE EXCEPTION 'cost_already_set';
  END IF;

  UPDATE public.product_variants
  SET
    avg_cost_pence = p_unit_cost_pence,
    updated_at = now()
  WHERE id = p_variant_id;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_stock(uuid, integer, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_stock(uuid, integer, integer, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_opening_cost(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_opening_cost(uuid, integer) TO authenticated, service_role;
