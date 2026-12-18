/**
 * Map a stored dispatch_carrier (often Shippo rate.provider display name)
 * to the carrier token Shippo Track API expects.
 */
const PROVIDER_TO_TOKEN: Record<string, string> = {
  royalmail: "royal_mail",
  parcelforce: "parcelforce",
  evri: "evri",
  hermes: "evri",
  dpd: "dpd_uk",
  dpduk: "dpd_uk",
  ups: "ups",
  fedex: "fedex",
  dhl: "dhl_express",
  dhlexpress: "dhl_express",
  usps: "usps",
  yodel: "yodel",
};

function carrierKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Shippo placeholder / sandbox tracking numbers (all zeros). */
export function isShippoPlaceholderTrackingNumber(
  trackingNumber: string,
): boolean {
  return /^0+$/.test(trackingNumber.trim());
}

export function toShippoCarrierToken(carrier: string): string {
  const trimmed = carrier.trim();
  if (!trimmed) {
    throw new Error("carrier is required");
  }
  // Already a Shippo-style token (e.g. royal_mail).
  if (/^[a-z][a-z0-9_]*$/.test(trimmed)) {
    return trimmed;
  }
  const key = carrierKey(trimmed);
  if (PROVIDER_TO_TOKEN[key]) {
    return PROVIDER_TO_TOKEN[key];
  }
  return trimmed
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
}
