import { POSTGREST_PAGE } from "@/lib/pagination";

export async function fetchAllRows<T>(
  queryPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += POSTGREST_PAGE) {
    const { data, error } = await queryPage(from, from + POSTGREST_PAGE - 1);
    if (error) return { rows: [], error: error.message };
    const page = data ?? [];
    rows.push(...page);
    if (page.length < POSTGREST_PAGE) break;
  }
  return { rows, error: null };
}
