-- Step 59b: sellers may delete their own opening hours and time off.
-- Additive and idempotent. Do not apply from the app; apply after review.
-- Bookings are never deleted; cancel instead.

GRANT DELETE ON TABLE public.opening_hours TO authenticated;
GRANT DELETE ON TABLE public.time_off TO authenticated;

DROP POLICY IF EXISTS opening_hours_delete_own ON public.opening_hours;
CREATE POLICY opening_hours_delete_own ON public.opening_hours
  FOR DELETE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );

DROP POLICY IF EXISTS time_off_delete_own ON public.time_off;
CREATE POLICY time_off_delete_own ON public.time_off
  FOR DELETE TO authenticated
  USING (
    business_id IN (SELECT id FROM public.businesses WHERE owner_user_id = auth.uid())
  );
