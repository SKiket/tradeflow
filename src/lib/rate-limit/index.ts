import * as Sentry from "@sentry/nextjs";
import { headers } from "next/headers";

import { isVercelProduction } from "@/lib/api/runtime-env";
import { resolveLang, t } from "@/lib/i18n";
import {
  RATE_LIMIT_ERROR_REPORT_MS,
  RATE_LIMIT_KEY_PART_MAX,
  RATE_LIMIT_TIMEOUT_MS,
  RATE_LIMITS,
  type RateLimitName,
} from "@/lib/rate-limit/limits";
import { createAdminClient } from "@/lib/supabase/admin";

export type RateLimitResult = { allowed: boolean; retryAfter: number };

const ALLOW: RateLimitResult = { allowed: true, retryAfter: 0 };

let lastErrorReport = 0;

/**
 * RATE_LIMIT_DISABLED=true is a local test-only switch so verify scripts can
 * open public pages repeatedly. Ignored when VERCEL_ENV is production.
 */
export function rateLimitDisabled(): boolean {
  return process.env.RATE_LIMIT_DISABLED === "true" && !isVercelProduction();
}

function failOpen(error: unknown): RateLimitResult {
  const now = Date.now();
  if (now - lastErrorReport >= RATE_LIMIT_ERROR_REPORT_MS) {
    lastErrorReport = now;
    const message =
      error instanceof Error
        ? error.message
        : String((error as { message?: unknown })?.message ?? error);
    try {
      Sentry.captureException(new Error(`rate_limit_failed: ${message}`));
    } catch {
      // Reporting must never block a request.
    }
  }
  return ALLOW;
}

function part(value: string): string {
  return value.trim().slice(0, RATE_LIMIT_KEY_PART_MAX);
}

export function clientIp(requestHeaders: Headers): string {
  const forwarded = requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim();
  const real = requestHeaders.get("x-real-ip")?.trim();
  return part(forwarded || real || "unknown");
}

export function rateLimitKey(routeKey: string, ip: string, identity?: string): string {
  return identity ? `${routeKey}:${ip}:${part(identity)}` : `${routeKey}:${ip}`;
}

/** Count one hit on a fully built key. Fails open. */
export async function countHit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  if (rateLimitDisabled()) return ALLOW;
  try {
    const { data, error } = await createAdminClient()
      .rpc("check_rate_limit", {
        p_key: key,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      })
      .abortSignal(AbortSignal.timeout(RATE_LIMIT_TIMEOUT_MS));
    if (error) return failOpen(error);
    const row = (Array.isArray(data) ? data[0] : data) as
      | { allowed?: unknown; retry_after_seconds?: unknown }
      | null
      | undefined;
    if (typeof row?.allowed !== "boolean") return failOpen("unexpected result");
    if (row.allowed) return ALLOW;
    const retryAfter = Number(row.retry_after_seconds);
    return {
      allowed: false,
      retryAfter: Math.min(windowSeconds, Math.max(1, retryAfter || windowSeconds)),
    };
  } catch (error) {
    return failOpen(error);
  }
}

/** Count a request per client IP (plus optional identity). Fails open. */
export async function rateLimit(
  routeKey: string,
  limit: number,
  windowSeconds: number,
  identity?: string,
  requestHeaders?: Headers,
): Promise<RateLimitResult> {
  if (rateLimitDisabled()) return ALLOW;
  try {
    const ip = clientIp(requestHeaders ?? (await headers()));
    return await countHit(rateLimitKey(routeKey, ip, identity), limit, windowSeconds);
  } catch (error) {
    return failOpen(error);
  }
}

export function tooManyRequests(
  retryAfter: number,
  requestHeaders: Headers,
  format: "page" | "api",
): Response {
  const accept = requestHeaders.get("accept-language") ?? "";
  const message = t("rate_limit.wait", resolveLang(accept.split(",")[0]));
  const responseHeaders = {
    "Retry-After": String(retryAfter),
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "private, no-store, max-age=0, must-revalidate",
    "Content-Type": format === "api" ? "application/json" : "text/plain; charset=utf-8",
  };
  const body = format === "api" ? JSON.stringify({ ok: false, error: message }) : message;
  return new Response(body, { status: 429, headers: responseHeaders });
}

/** Apply named per-IP limits in order. Returns a 429 response or null. */
export async function limitRequest(
  request: { headers: Headers },
  names: RateLimitName | RateLimitName[],
  format: "page" | "api" = "api",
): Promise<Response | null> {
  for (const name of Array.isArray(names) ? names : [names]) {
    const { limit, windowSeconds } = RATE_LIMITS[name];
    const result = await rateLimit(name, limit, windowSeconds, undefined, request.headers);
    if (!result.allowed) return tooManyRequests(result.retryAfter, request.headers, format);
  }
  return null;
}

export function tokenFailureKey(orderRef: string): string {
  let ref = orderRef;
  for (let i = 0; i < 3 && ref.includes("%"); i += 1) {
    try {
      ref = decodeURIComponent(ref);
    } catch {
      break;
    }
  }
  return `tokenFailures:${part(ref)}`;
}

/** Read the failed-token count for an order reference without incrementing it. */
export async function tokenFailuresBlocked(orderRef: string): Promise<RateLimitResult> {
  if (rateLimitDisabled()) return ALLOW;
  const { limit, windowSeconds } = RATE_LIMITS.tokenFailures;
  try {
    const { data, error } = await createAdminClient()
      .from("rate_limit_hits")
      .select("window_start, hits")
      .eq("key", tokenFailureKey(orderRef))
      .order("window_start", { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(RATE_LIMIT_TIMEOUT_MS))
      .maybeSingle();
    if (error) return failOpen(error);
    if (!data || Number(data.hits) < limit) return ALLOW;
    const endsAt = Date.parse(String(data.window_start)) + windowSeconds * 1000;
    const remaining = Math.ceil((endsAt - Date.now()) / 1000);
    if (!(remaining > 0)) return ALLOW;
    return { allowed: false, retryAfter: Math.min(windowSeconds, remaining) };
  } catch (error) {
    return failOpen(error);
  }
}

export async function recordTokenFailure(orderRef: string): Promise<void> {
  const { limit, windowSeconds } = RATE_LIMITS.tokenFailures;
  await countHit(tokenFailureKey(orderRef), limit, windowSeconds);
}

/** IP limit, then the per-reference failed-token cap. Runs before any booking lookup. */
export async function limitBookingManage(
  request: { headers: Headers },
  bookingRef: string,
  format: "page" | "api",
): Promise<Response | null> {
  const limited = await limitRequest(request, "bookingManage", format);
  if (limited) return limited;
  const failures = await tokenFailuresBlocked(bookingRef || "booking");
  return failures.allowed ? null : tooManyRequests(failures.retryAfter, request.headers, format);
}

/** IP limit, then the per-reference failed-token cap. Runs before any quote lookup. */
export async function limitQuoteAccess(
  request: { headers: Headers },
  quoteRef: string,
  format: "page" | "api",
): Promise<Response | null> {
  const limited = await limitRequest(request, "bookingManage", format);
  if (limited) return limited;
  const failures = await tokenFailuresBlocked(quoteRef || "quote");
  return failures.allowed ? null : tooManyRequests(failures.retryAfter, request.headers, format);
}

/** Door check-in: per IP, then per event, then failed-token cap. */
export async function limitDoorCheckIn(
  request: { headers: Headers },
  eventId: string,
  format: "page" | "api",
): Promise<Response | null> {
  const ipLimited = await limitRequest(
    request,
    format === "page" ? "doorPage" : "doorCheckIn",
    format,
  );
  if (ipLimited) return ipLimited;
  if (format === "api") {
    const eventLimit = RATE_LIMITS.doorCheckInEvent;
    const eventHit = await countHit(
      `doorCheckInEvent:${eventId || "door"}`,
      eventLimit.limit,
      eventLimit.windowSeconds,
    );
    if (!eventHit.allowed) {
      return tooManyRequests(eventHit.retryAfter, request.headers, format);
    }
  }
  const failures = await tokenFailuresBlocked(eventId || "door");
  return failures.allowed ? null : tooManyRequests(failures.retryAfter, request.headers, format);
}

/** IP limit, then the per-reference failed-token cap. Runs before any order lookup. */
export async function limitTracking(
  request: { headers: Headers },
  name: "tracking" | "returnRequest",
  orderRef: string,
  format: "page" | "api",
): Promise<Response | null> {
  const limited = await limitRequest(request, name, format);
  if (limited) return limited;
  const failures = await tokenFailuresBlocked(orderRef);
  return failures.allowed ? null : tooManyRequests(failures.retryAfter, request.headers, format);
}
