import { randomBytes } from "node:crypto";

const QUOTE_REF_RE = /^QT-[0-9A-F]{8}$/;

/** QT- plus 8 hex characters. Same style as booking refs. */
export function generateQuoteRef(): string {
  return `QT-${randomBytes(4).toString("hex").toUpperCase()}`;
}

export function quoteRefParam(value: unknown): string {
  const ref = typeof value === "string" ? value.trim().toUpperCase() : "";
  return QUOTE_REF_RE.test(ref) ? ref : "";
}
