import { createHmac, timingSafeEqual } from "node:crypto";

import { ticketRefParam } from "@/lib/events/format";
import { recordTokenFailure } from "@/lib/rate-limit";
import { publicAppOrigin } from "@/lib/storefront/url";

const ORDER_PURPOSE = "ticket-order:v1";
const ACCESS_PURPOSE = "ticket-access:v1";
const QR_PURPOSE = "ticket-qr:v1";
const DOOR_PURPOSE = "event-door:v1";
const ORDER_REF_RE = /^TO-[0-9A-F]{8}$/;
const TICKET_REF_RE = /^TK-[0-9A-F]{8}$/;
const QR_CODE_RE = /^[0-9a-f]{8}$/;
const DUMMY = "0".repeat(64);
const DUMMY_QR = "0".repeat(8);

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

/** First 8 hex chars of HMAC-SHA256 for the current ticket access version. */
export function ticketQrCode(ticketRef: string, accessTokenVersion: number): string {
  return sign(
    `${QR_PURPOSE}:${ticketRef.trim().toUpperCase()}:${Math.trunc(accessTokenVersion)}`,
  ).slice(0, 8);
}

export function ticketQrCodeMatches(
  ticketRef: string,
  accessTokenVersion: number,
  given: string,
): boolean {
  const expected = ticketQrCode(ticketRef, accessTokenVersion) || DUMMY_QR;
  const code = given.trim().toLowerCase();
  return matches(expected, code) && QR_CODE_RE.test(code);
}

export function ticketQrPayload(ticketRef: string, accessTokenVersion: number): string {
  const ref = ticketRef.trim().toUpperCase();
  return `${ref}.${ticketQrCode(ref, accessTokenVersion)}`;
}

/**
 * Accepts a typed ref (`TK-XXXXXXXX`) or a scanned payload (`TK-XXXXXXXX.code`).
 * A plain typed ref with no code is allowed: staff can read the holder name in
 * the result and confirm it matches the person at the door. A scanned code is
 * bound to access_token_version, so a transferred ticket's old QR fails.
 */
export function parseTicketScan(
  value: unknown,
): { ref: string; code: string | null } | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().toUpperCase();
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot === -1) {
    return TICKET_REF_RE.test(raw) ? { ref: raw, code: null } : null;
  }
  const ref = raw.slice(0, dot);
  const code = raw.slice(dot + 1).toLowerCase();
  if (!TICKET_REF_RE.test(ref) || !QR_CODE_RE.test(code)) return null;
  return { ref, code };
}

export function doorToken(eventId: string, doorLinkVersion: number): string {
  return sign(
    `${DOOR_PURPOSE}:${eventId.trim().toLowerCase()}:${Math.trunc(doorLinkVersion)}`,
  );
}

export function doorTokenMatches(
  eventId: string,
  doorLinkVersion: number,
  given: string,
): boolean {
  return matches(doorToken(eventId, doorLinkVersion) || DUMMY, given);
}

export async function hasDoorAccess(input: {
  eventId: string;
  doorLinkVersion: number;
  token: string;
}): Promise<boolean> {
  const allowed =
    input.doorLinkVersion >= 1 &&
    doorTokenMatches(input.eventId, input.doorLinkVersion, input.token);
  if (!allowed) await recordTokenFailure(input.eventId || "door");
  return allowed;
}

export function doorPath(eventId: string, doorLinkVersion: number): string {
  const token = doorToken(eventId, doorLinkVersion);
  const params = new URLSearchParams({ t: token });
  return `/door/${encodeURIComponent(eventId)}?${params.toString()}`;
}

export function doorUrl(eventId: string, doorLinkVersion: number): string {
  return `${publicAppOrigin()}${doorPath(eventId, doorLinkVersion)}`;
}
