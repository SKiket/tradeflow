-- Step 35b: revoke anon table access and extra authenticated table privileges.
-- No data changes. service_role and postgres are untouched.
-- Anon client in src/ touches no public tables (storefront/tracking use service role).

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;

REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM authenticated;

DROP POLICY IF EXISTS deletion_requests_select ON public.deletion_requests;
CREATE POLICY deletion_requests_select ON public.deletion_requests
  FOR SELECT TO authenticated
  USING (
    business_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.businesses b
      WHERE b.id = deletion_requests.business_id
        AND b.owner_user_id = auth.uid()
        AND b.deleted_at IS NULL
    )
  );

DROP POLICY IF EXISTS pending_replays_select ON public.pending_replays;
CREATE POLICY pending_replays_select ON public.pending_replays
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.businesses b
      WHERE b.id = pending_replays.business_id
        AND b.owner_user_id = auth.uid()
        AND b.deleted_at IS NULL
    )
  );

DROP POLICY IF EXISTS pending_replays_delete ON public.pending_replays;
CREATE POLICY pending_replays_delete ON public.pending_replays
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.businesses b
      WHERE b.id = pending_replays.business_id
        AND b.owner_user_id = auth.uid()
        AND b.deleted_at IS NULL
    )
  );

DROP POLICY IF EXISTS product_images_select_public ON public.product_images;
CREATE POLICY product_images_select_public ON public.product_images
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.products p
      WHERE p.id = product_images.product_id
        AND p.active = TRUE
        AND p.deleted_at IS NULL
    )
  );
