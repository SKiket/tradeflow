-- Step 55f: remove the verify-only restock-failure helpers from
-- 20261117230000_mark_order_returned.sql so production no longer
-- carries failure-injection functions. Idempotent. Do not apply from
-- the app; apply after review.

DROP TRIGGER IF EXISTS trg_verify_force_restock_fail ON public.inventory_movements;

DROP FUNCTION IF EXISTS public.verify_install_restock_fail_trigger();
DROP FUNCTION IF EXISTS public.verify_remove_restock_fail_trigger();
DROP FUNCTION IF EXISTS public._trg_verify_force_restock_fail();
