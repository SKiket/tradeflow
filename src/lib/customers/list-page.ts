import type { SupabaseClient } from "@supabase/supabase-js";

import {
  compareCustomersByRecentActivity,
  EMPTY_CUSTOMER_LIFETIME,
  lifetimeByCustomerId,
} from "@/lib/customers/lifetime";
import {
  CUSTOMER_SEGMENTS,
  customerMatchesSegment,
  parseCustomerSegment,
  type CustomerSegment,
} from "@/lib/customers/segments";
import {
  clampListPage,
  pageWindow,
  parseListPage,
  slicePage,
} from "@/lib/pagination";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export const CUSTOMERS_PAGE_SIZE = 50;

export type CustomerListRow = {
  id: string;
  name: string | null;
  phone_e164: string;
  order_count: number;
  lifetime_value_pence: number;
  last_order_at: string | null;
  tags: string[];
  created_at?: string | null;
};

export type CustomerSort = "recent" | "lifetime";

export type CustomersPageData = {
  customers: CustomerListRow[];
  listed: CustomerListRow[];
  pageRows: CustomerListRow[];
  topCustomers: CustomerListRow[];
  segmentCounts: Record<CustomerSegment, number>;
  lapsedCount: number;
  totalCustomers: number;
  listedTotal: number;
  totalOrderCount: number;
  page: number;
  pageSize: number;
  pageCount: number;
  from: number;
  to: number;
  segment: CustomerSegment;
  sort: CustomerSort;
  error: string | null;
};

export function parseCustomerSort(value: string | undefined): CustomerSort {
  return value === "lifetime" ? "lifetime" : "recent";
}

export function compareByLifetime(a: CustomerListRow, b: CustomerListRow): number {
  if (a.lifetime_value_pence !== b.lifetime_value_pence) {
    return b.lifetime_value_pence - a.lifetime_value_pence;
  }
  if (a.order_count !== b.order_count) return b.order_count - a.order_count;
  return compareCustomersByRecentActivity(a, b);
}

export function customersHref(opts: {
  segment: string;
  range: string;
  sort: string;
  page?: number;
}): string {
  const params = new URLSearchParams();
  params.set("sort", opts.sort);
  params.set("range", opts.range);
  params.set("segment", opts.segment);
  if (opts.page && opts.page > 1) params.set("page", String(opts.page));
  return `/dashboard/customers?${params.toString()}`;
}

export async function loadCustomersPageData(
  supabase: SupabaseClient,
  businessId: string,
  params: {
    segment?: string;
    sort?: string;
    page?: string;
  } = {},
): Promise<CustomersPageData> {
  const segment = parseCustomerSegment(params.segment);
  const sort = parseCustomerSort(params.sort);

  const [customerResult, orderResult] = await Promise.all([
    fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("customers")
        .select("id, name, phone_e164, tags, created_at")
        .eq("business_id", businessId)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("orders")
        .select(
          "customer_id, status, total_pence, refunded_amount_pence, created_at",
        )
        .eq("business_id", businessId)
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  const empty: CustomersPageData = {
    customers: [],
    listed: [],
    pageRows: [],
    topCustomers: [],
    segmentCounts: { all: 0, new: 0, repeat: 0, lapsed: 0 },
    lapsedCount: 0,
    totalCustomers: 0,
    listedTotal: 0,
    totalOrderCount: 0,
    page: 1,
    pageSize: CUSTOMERS_PAGE_SIZE,
    pageCount: 1,
    from: 0,
    to: 0,
    segment,
    sort,
    error: customerResult.error ?? orderResult.error,
  };

  if (empty.error) return empty;

  const lifetime = lifetimeByCustomerId(
    orderResult.rows.map((row) => ({
      customer_id: (row.customer_id as string | null) ?? null,
      status: row.status as string,
      total_pence: (row.total_pence as number) ?? 0,
      refunded_amount_pence: (row.refunded_amount_pence as number | null) ?? 0,
      created_at: row.created_at as string,
    })),
  );

  const customers: CustomerListRow[] = customerResult.rows.map((row) => {
    const stats = lifetime.get(row.id as string) ?? EMPTY_CUSTOMER_LIFETIME;
    return {
      id: row.id as string,
      name: (row.name as string | null) ?? null,
      phone_e164: row.phone_e164 as string,
      order_count: stats.order_count,
      lifetime_value_pence: stats.lifetime_value_pence,
      last_order_at: stats.last_order_at,
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      created_at: (row.created_at as string | null) ?? null,
    };
  });

  const sorted =
    sort === "lifetime"
      ? [...customers].sort(compareByLifetime)
      : [...customers].sort(compareCustomersByRecentActivity);

  const listed = sorted.filter((row) => customerMatchesSegment(row, segment));
  const topCustomers = [...customers]
    .filter((row) => row.lifetime_value_pence > 0)
    .sort(compareByLifetime);

  const segmentCounts = {
    all: 0,
    new: 0,
    repeat: 0,
    lapsed: 0,
  } as Record<CustomerSegment, number>;
  for (const value of CUSTOMER_SEGMENTS) {
    segmentCounts[value] = customers.filter((row) =>
      customerMatchesSegment(row, value),
    ).length;
  }

  const listedTotal = listed.length;
  const page = clampListPage(
    parseListPage(params.page),
    listedTotal,
    CUSTOMERS_PAGE_SIZE,
  );
  const pageCount = Math.max(1, Math.ceil(listedTotal / CUSTOMERS_PAGE_SIZE) || 1);
  const { from, to } = pageWindow(page, CUSTOMERS_PAGE_SIZE, listedTotal);

  return {
    customers,
    listed,
    pageRows: slicePage(listed, page, CUSTOMERS_PAGE_SIZE),
    topCustomers,
    segmentCounts,
    lapsedCount: segmentCounts.lapsed,
    totalCustomers: customers.length,
    listedTotal,
    totalOrderCount: customers.reduce((sum, row) => sum + row.order_count, 0),
    page,
    pageSize: CUSTOMERS_PAGE_SIZE,
    pageCount,
    from,
    to,
    segment,
    sort,
    error: null,
  };
}
