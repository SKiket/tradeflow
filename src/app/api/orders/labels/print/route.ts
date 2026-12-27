import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { mergeLabelPdfs } from "@/lib/orders/merge-label-pdfs";
import { loadTodayDispatchedOrderIds } from "@/lib/orders/today-dispatched-ids";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

const IN_CHUNK = 200;

export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = request.nextUrl;
  const all = url.searchParams.get("all") === "1";
  const rawIds = url.searchParams.get("orderIds") ?? "";
  let orderIds = rawIds
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (all) {
    orderIds = await loadTodayDispatchedOrderIds(auth.supabase);
  }

  if (!orderIds.length) {
    return NextResponse.json(
      { ok: false, error: "No labels are ready to print." },
      { status: 404 },
    );
  }

  const allowed = new Set<string>();
  for (let i = 0; i < orderIds.length; i += IN_CHUNK) {
    const slice = orderIds.slice(i, i + IN_CHUNK);
    const { data: orders } = await auth.supabase
      .from("orders")
      .select("id")
      .in("id", slice)
      .is("deleted_at", null);
    for (const row of orders ?? []) allowed.add(String(row.id));
  }
  const visibleIds = orderIds.filter((id) => allowed.has(id));
  if (!visibleIds.length) {
    return NextResponse.json(
      { ok: false, error: "No labels are ready to print." },
      { status: 404 },
    );
  }

  const shipments: Array<{
    order_id: string;
    parcel_index: number;
    label_url: string | null;
  }> = [];
  for (let i = 0; i < visibleIds.length; i += IN_CHUNK) {
    const slice = visibleIds.slice(i, i + IN_CHUNK);
    const page = await fetchAllRows<{
      order_id: string;
      parcel_index: number;
      label_url: string | null;
    }>((from, to) =>
      auth.supabase
        .from("order_shipments")
        .select("order_id, parcel_index, label_url")
        .in("order_id", slice)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    );
    if (page.error) {
      return NextResponse.json(
        { ok: false, error: "No labels are ready to print." },
        { status: 404 },
      );
    }
    shipments.push(...page.rows);
  }

  const byOrder = new Map<string, Array<{ parcel_index: number; label_url: string | null }>>();
  for (const row of shipments) {
    const orderId = String(row.order_id);
    const list = byOrder.get(orderId) ?? [];
    list.push({
      parcel_index: Number(row.parcel_index ?? 0),
      label_url: typeof row.label_url === "string" ? row.label_url : null,
    });
    byOrder.set(orderId, list);
  }

  const urls: Array<string | null> = [];
  for (const orderId of visibleIds) {
    const rows = (byOrder.get(orderId) ?? []).sort(
      (a, b) => a.parcel_index - b.parcel_index,
    );
    for (const row of rows) urls.push(row.label_url);
  }

  const merged = await mergeLabelPdfs(urls);
  if (!merged.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: merged.error,
        skipped: merged.skipped,
      },
      { status: merged.status },
    );
  }

  return new NextResponse(Buffer.from(merged.pdf), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="labels.pdf"',
      "X-Skipped-Labels": JSON.stringify(merged.skipped),
    },
  });
}
