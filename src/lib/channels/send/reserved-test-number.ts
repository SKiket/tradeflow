/** Ofcom drama range: +447700900000 to +447700900999. */
const RESERVED_TEST_NUMBER_RE = /^\+447700900\d{3}$/;

export function isReservedTestNumber(
  phoneE164: string | null | undefined,
): boolean {
  const phone = String(phoneE164 ?? "")
    .trim()
    .replace(/^whatsapp:/i, "");
  return RESERVED_TEST_NUMBER_RE.test(phone);
}

/** Throwaway verify shops use this slug prefix only. */
export function isZzTestShopSlug(slug: string | null | undefined): boolean {
  return String(slug ?? "").startsWith("zz-test-");
}

export function lastThreeDigits(phoneE164: string | null | undefined): string {
  const digits = String(phoneE164 ?? "").replace(/\D/g, "");
  if (!digits) return "(none)";
  return digits.slice(-3);
}
