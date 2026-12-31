/**
 * Format integer pence as pounds.
 * English: £12.00. French: 12,00 £ (never the ISO code £GB).
 */
export function formatGbpPence(pence: number, lang: "en" | "fr" = "en"): string {
  const safe = Math.max(0, Math.trunc(Number(pence) || 0));
  const pounds = (safe / 100).toFixed(2);
  if (lang === "fr") return `${pounds.replace(".", ",")} £`;
  return `£${pounds}`;
}
