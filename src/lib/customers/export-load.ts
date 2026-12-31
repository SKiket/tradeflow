import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buildCustomersCsv,
  customerMatchesSearch,
  type CustomerCsvRow,
} from "@/lib/customers/csv-export";
import { loadCustomersPageData } from "@/lib/customers/list-page";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export async function loadCustomersCsv(
  supabase: SupabaseClient,
  businessId: string,
  params: { segment?: string; q?: string } = {},
): Promise<{ csv: string; rowCount: number } | { error: string }> {
  const list = await loadCustomersPageData(supabase, businessId, {
    segment: params.segment,
  });
  if (list.error) return { error: list.error };

  const { rows: consentRows, error } = await fetchAllRows<Record<string, unknown>>(
    (from, to) =>
      supabase
        .from("customers")
        .select(
          "id, broadcast_opt_in, marketing_opted_in_at, marketing_consent_source, anonymised_at, deleted_at",
        )
        .eq("business_id", businessId)
        .order("id", { ascending: true })
        .range(from, to),
  );
  if (error) return { error };

  const consentById = new Map(
    consentRows.map((row) => [row.id as string, row]),
  );
  const query = params.q ?? "";

  const csvRows: CustomerCsvRow[] = [];
  for (const row of list.listed) {
    const consent = consentById.get(row.id);
    if (!consent) continue;
    if (consent.anonymised_at || consent.deleted_at) continue;
    const csvRow: CustomerCsvRow = {
      name: row.name ?? "",
      phone: row.phone_e164,
      orders: row.order_count,
      totalSpentPence: row.lifetime_value_pence,
      lastOrderDate: row.last_order_at,
      marketingOptIn: consent.broadcast_opt_in !== false,
      optInDate: (consent.marketing_opted_in_at as string | null) ?? null,
      consentSource: (consent.marketing_consent_source as string | null) ?? null,
      tags: row.tags,
      anonymisedAt: (consent.anonymised_at as string | null) ?? null,
      deletedAt: (consent.deleted_at as string | null) ?? null,
    };
    if (
      !customerMatchesSearch(
        { name: csvRow.name, phone: csvRow.phone, tags: csvRow.tags },
        query,
      )
    ) {
      continue;
    }
    csvRows.push(csvRow);
  }

  return { csv: buildCustomersCsv(csvRows), rowCount: csvRows.length };
}
