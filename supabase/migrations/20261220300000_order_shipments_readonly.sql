-- Step 35a: sellers may only SELECT their shipment rows.
-- Writes go through the service role. No data or column changes.

REVOKE INSERT, UPDATE, DELETE ON TABLE public.order_shipments FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.order_shipments FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.order_shipments FROM PUBLIC;

DROP POLICY IF EXISTS order_shipments_insert ON public.order_shipments;
DROP POLICY IF EXISTS order_shipments_update ON public.order_shipments;
DROP POLICY IF EXISTS order_shipments_delete ON public.order_shipments;

REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.order_shipments FROM authenticated;
REVOKE ALL ON TABLE public.order_shipments FROM anon;
