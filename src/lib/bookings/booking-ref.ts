import { randomBytes } from "node:crypto";

/** BK- plus 8 hex characters. Do not use the TF- order generator. */
export function generateBookingRef(): string {
  return `BK-${randomBytes(4).toString("hex").toUpperCase()}`;
}
