import { createHmac, timingSafeEqual } from "node:crypto";

import { recordTokenFailure } from "@/lib/rate-limit";
import { publicAppOrigin } from "@/lib/storefront/url";

import { quoteRefParam } from "@/lib/quotes/quote-ref";

const PURPOSE = "quote:v1";
const DUMMY = "0".repeat(64);

function secret(): string {
  return process.env.CRON_SHARED_SECRET?.trim() || "";
}

export function quoteAccessToken(slug: string, quoteRef: string): string {
  const key = secret();
  if (!key) return "";
  return createHmac("sha256", key)
    .update(`${PURPOSE}:${slug.trim().toLowerCase()}:${quoteRef.trim().toUpperCase()}`)
    .digest("hex");
}

export function quoteAccessTokenMatches(
  slug: string,
  quoteRef: string,
  given: string,
): boolean {
  const expected = quoteAccessToken(slug, quoteRef) || DUMMY;
  const a = Buffer.from(expected);
  const b = Buffer.from(given || DUMMY);
  if (a.length !== b.length) {
    timingSafeEqual(a, Buffer.alloc(a.length));
    return false;
  }
  return timingSafeEqual(a, b) && Boolean(given) && Boolean(secret());
}

export async function hasQuoteAccess(input: {
  slug: string;
  quoteRef: string;
  token: string;
}): Promise<boolean> {
  const ref = quoteRefParam(input.quoteRef);
  const allowed = Boolean(ref) && quoteAccessTokenMatches(input.slug, ref, input.token);
  if (!allowed) await recordTokenFailure(ref || input.quoteRef || "quote");
  return allowed;
}

export function quoteAccessPath(slug: string, quoteRef: string): string {
  const token = quoteAccessToken(slug, quoteRef);
  const params = new URLSearchParams({ ref: quoteRef, t: token });
  return `/s/${encodeURIComponent(slug)}/quote?${params.toString()}`;
}

export function quoteAccessUrl(slug: string, quoteRef: string): string {
  return `${publicAppOrigin()}${quoteAccessPath(slug, quoteRef)}`;
}
