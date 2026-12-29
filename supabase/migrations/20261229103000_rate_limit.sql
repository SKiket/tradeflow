-- Step 55e: fixed-window rate limits for public routes.
-- Service role only. Additive only. Do not apply from the app; apply after review.

CREATE TABLE IF NOT EXISTS public.rate_limit_hits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

CREATE INDEX IF NOT EXISTS rate_limit_hits_window_start_idx
  ON public.rate_limit_hits (window_start);

ALTER TABLE public.rate_limit_hits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rate_limit_hits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rate_limit_hits TO service_role;

CREATE OR REPLACE FUNCTION public.check_rate_limit(
  p_key text,
  p_limit int,
  p_window_seconds int
)
RETURNS TABLE (allowed boolean, retry_after_seconds int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_start timestamptz;
  v_hits integer;
BEGIN
  IF p_key IS NULL OR p_limit IS NULL OR p_window_seconds IS NULL OR p_window_seconds <= 0 THEN
    RAISE EXCEPTION 'invalid rate limit arguments';
  END IF;

  v_start := to_timestamp(
    (floor(extract(epoch FROM v_now) / p_window_seconds) * p_window_seconds)::double precision
  );

  INSERT INTO public.rate_limit_hits AS r (key, window_start, hits)
  VALUES (p_key, v_start, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;

  -- About 1% of calls clear finished windows, so no cron job is needed.
  IF random() < 0.01 THEN
    DELETE FROM public.rate_limit_hits
    WHERE window_start < v_now - interval '1 hour';
  END IF;

  allowed := v_hits <= p_limit;
  retry_after_seconds := CASE
    WHEN allowed THEN 0
    ELSE GREATEST(
      1,
      ceil(extract(epoch FROM (v_start + make_interval(secs => p_window_seconds) - v_now)))::int
    )
  END;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.check_rate_limit(text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, int, int) TO service_role;
