import { createHmac, timingSafeEqual } from "node:crypto";

import { recordTokenFailure } from "@/lib/rate-limit";
import { publicAppOrigin } from "@/lib/storefront/url";

const PURPOSE = "booking-manage:v1";
const REF_RE = /^(BK|TF)-[0-9A-F]{8}$/i;
const DUMMY = "0".repeat(64);

function secret(): string {
  return process.env.CRON_SHARED_SECRET?.trim() || "";
}

export function bookingManageToken(slug: string, bookingRef: string): string {
  const key = secret();
  if (!key) return "";
  return createHmac("sha256", key)
    .update(`${PURPOSE}:${slug.trim().toLowerCase()}:${bookingRef.trim().toUpperCase()}`)
    .digest("hex");
}

export function bookingManageTokenMatches(
  slug: string,
  bookingRef: string,
  given: string,
): boolean {
  const expected = bookingManageToken(slug, bookingRef) || DUMMY;
  const a = Buffer.from(expected);
  const b = Buffer.from(given || DUMMY);
  if (a.length !== b.length) {
    timingSafeEqual(a, Buffer.alloc(a.length));
    return false;
  }
  return timingSafeEqual(a, b) && Boolean(given) && Boolean(secret());
}

export function bookingRefParam(value: unknown): string {
  const ref = typeof value === "string" ? value.trim().toUpperCase() : "";
  return REF_RE.test(ref) ? ref : "";
}

export async function hasBookingManageAccess(input: {
  slug: string;
  bookingRef: string;
  token: string;
}): Promise<boolean> {
  const ref = bookingRefParam(input.bookingRef);
  const allowed =
    Boolean(ref) && bookingManageTokenMatches(input.slug, ref, input.token);
  if (!allowed) await recordTokenFailure(ref || input.bookingRef || "booking");
  return allowed;
}

export function bookingManagePath(slug: string, bookingRef: string): string {
  const token = bookingManageToken(slug, bookingRef);
  const params = new URLSearchParams({ ref: bookingRef, t: token });
  return `/s/${encodeURIComponent(slug)}/book/manage?${params.toString()}`;
}

export function bookingManageUrl(slug: string, bookingRef: string): string {
  return `${publicAppOrigin()}${bookingManagePath(slug, bookingRef)}`;
}
