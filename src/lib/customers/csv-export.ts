/** Pure customer CSV helpers for the seller dashboard export. */

export const CUSTOMER_CSV_HEADERS = [
  "name",
  "phone",
  "orders",
  "total spent",
  "last order date",
  "marketing opt-in",
  "opt-in date",
  "consent source",
  "tags",
] as const;

export type CustomerCsvRow = {
  name: string;
  phone: string;
  orders: number;
  totalSpentPence: number;
  lastOrderDate: string | null;
  marketingOptIn: boolean;
  optInDate: string | null;
  consentSource: string | null;
  tags: string[];
  anonymisedAt?: string | null;
  deletedAt?: string | null;
};

const INJECTION_PREFIX = /^[=+\-@\t\r]/;

/** Prefix spreadsheet formula / control starters with a single quote. */
export function neutraliseCustomerCsvCell(value: string): string {
  if (INJECTION_PREFIX.test(value)) {
    return `'${value}`;
  }
  return value;
}

/** RFC 4180 field: quote when the cell has comma, quote, CR, or LF. */
export function escapeCustomerCsvField(raw: string): string {
  const value = neutraliseCustomerCsvCell(raw);
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatGbpFromPence(pence: number): string {
  return (pence / 100).toFixed(2);
}

export function formatCsvDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export function customerExportFilename(now = new Date()): string {
  return `jelillow-customers-${now.toISOString().slice(0, 10)}.csv`;
}

export function customerMatchesSearch(
  row: { name: string; phone: string; tags: string[] },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [row.name, row.phone, ...row.tags].join(" ").toLowerCase();
  return haystack.includes(q);
}

export function isExportableCustomer(row: {
  anonymisedAt?: string | null;
  deletedAt?: string | null;
}): boolean {
  return !row.anonymisedAt && !row.deletedAt;
}

export function buildCustomersCsv(rows: CustomerCsvRow[]): string {
  const exportable = rows.filter(isExportableCustomer);
  const lines = [
    CUSTOMER_CSV_HEADERS.join(","),
    ...exportable.map((row) =>
      [
        row.name,
        row.phone,
        String(row.orders),
        formatGbpFromPence(row.totalSpentPence),
        formatCsvDate(row.lastOrderDate),
        row.marketingOptIn ? "yes" : "no",
        formatCsvDate(row.optInDate),
        row.consentSource ?? "",
        row.tags.join("|"),
      ]
        .map((cell) => escapeCustomerCsvField(cell))
        .join(","),
    ),
  ];
  return `\uFEFF${lines.join("\n")}\n`;
}
