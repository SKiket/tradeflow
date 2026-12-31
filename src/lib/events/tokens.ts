import { createHmac, timingSafeEqual } from "node:crypto";

import { ticketRefParam } from "@/lib/events/format";
import { recordTokenFailure } from "@/lib/rate-limit";
import { publicAppOrigin } from "@/lib/storefront/url";

const ORDER_PURPOSE = "ticket-order:v1";
const ACCESS_PURPOSE = "ticket-access:v1";
const ORDER_REF_RE = /^TO-[0-9A-F]{8}$/;
const DUMMY = "0".repeat(64);

function secret(): string {
  return process.env.CRON_SHARED_SECRET?.trim() || "";
}

function sign(payload: string): string {
  const key = secret();
  if (!key) return "";
  return createHmac("sha256", key).update(payload).digest("hex");
}

function matches(expected: string, given: string): boolean {
  const a = Buffer.from(expected || DUMMY);
  const b = Buffer.from(given || DUMMY);
  if (a.length !== b.length) {
    timingSafeEqual(a, Buffer.alloc(a.length));
    return false;
  }
  return timingSafeEqual(a, b) && Boolean(given) && Boolean(secret());
}

export function ticketOrderRefParam(value: unknown): string {
  const ref = typeof value === "string" ? value.trim().toUpperCase() : "";
  return ORDER_REF_RE.test(ref) ? ref : "";
}

export function ticketOrderToken(slug: string, orderRef: string): string {
  return sign(
    `${ORDER_PURPOSE}:${slug.trim().toLowerCase()}:${orderRef.trim().toUpperCase()}`,
  );
}

export function ticketOrderTokenMatches(
  slug: string,
  orderRef: string,
  given: string,
): boolean {
  return matches(ticketOrderToken(slug, orderRef) || DUMMY, given);
}

export function ticketAccessToken(
  slug: string,
  ticketRef: string,
  version: number,
): string {
  return sign(
    `${ACCESS_PURPOSE}:${slug.trim().toLowerCase()}:${ticketRef.trim().toUpperCase()}:${Math.trunc(version)}`,
  );
}

export function ticketAccessTokenMatches(
  slug: string,
  ticketRef: string,
  version: number,
  given: string,
): boolean {
  return matches(ticketAccessToken(slug, ticketRef, version) || DUMMY, given);
}

export async function hasTicketOrderAccess(input: {
  slug: string;
  orderRef: string;
  token: string;
}): Promise<boolean> {
  const ref = ticketOrderRefParam(input.orderRef);
  const allowed =
    Boolean(ref) && ticketOrderTokenMatches(input.slug, ref, input.token);
  if (!allowed) await recordTokenFailure(ref || input.orderRef || "ticket-order");
  return allowed;
}

export async function hasTicketAccess(input: {
  slug: string;
  ticketRef: string;
  version: number;
  token: string;
}): Promise<boolean> {
  const ref = ticketRefParam(input.ticketRef);
  const allowed =
    Boolean(ref) &&
    ticketAccessTokenMatches(input.slug, ref, input.version, input.token);
  if (!allowed) await recordTokenFailure(ref || input.ticketRef || "ticket");
  return allowed;
}

export function ticketOrderPath(slug: string, orderRef: string): string {
  const token = ticketOrderToken(slug, orderRef);
  const params = new URLSearchParams({ ref: orderRef, t: token });
  return `/s/${encodeURIComponent(slug)}/tickets/order?${params.toString()}`;
}

export function ticketOrderUrl(slug: string, orderRef: string): string {
  return `${publicAppOrigin()}${ticketOrderPath(slug, orderRef)}`;
}

export function ticketAccessPath(
  slug: string,
  ticketRef: string,
  version: number,
): string {
  const token = ticketAccessToken(slug, ticketRef, version);
  const params = new URLSearchParams({ t: token });
  return `/s/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(ticketRef)}?${params.toString()}`;
}

export function ticketAccessUrl(
  slug: string,
  ticketRef: string,
  version: number,
): string {
  return `${publicAppOrigin()}${ticketAccessPath(slug, ticketRef, version)}`;
}
