import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { mergeLabelPdfs } from "@/lib/orders/merge-label-pdfs";
import { ORDER_STATUS } from "@/lib/orders/status";

function londonYmd(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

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
    const today = londonYmd(new Date());
    const { data: history } = await auth.supabase
      .from("order_status_history")
      .select("order_id, changed_at")
      .eq("to_status", ORDER_STATUS.DISPATCHED);
    orderIds = [
      ...new Set(
        (history ?? [])
          .filter((row) => {
            const at =
              typeof row.changed_at === "string" ? row.changed_at : "";
            return at && londonYmd(new Date(at)) === today;
          })
          .map((row) => String(row.order_id)),
      ),
    ];
  }

  if (!orderIds.length) {
    return NextResponse.json(
      { ok: false, error: "No labels are ready to print." },
      { status: 404 },
    );
  }

  const { data: orders } = await auth.supabase
    .from("orders")
    .select("id")
    .in("id", orderIds)
    .is("deleted_at", null);
  const allowed = new Set((orders ?? []).map((row) => String(row.id)));
  const visibleIds = orderIds.filter((id) => allowed.has(id));
  if (!visibleIds.length) {
    return NextResponse.json(
      { ok: false, error: "No labels are ready to print." },
      { status: 404 },
    );
  }

  const { data: shipments, error } = await auth.supabase
    .from("order_shipments")
    .select("order_id, parcel_index, label_url")
    .in("order_id", visibleIds)
    .order("parcel_index", { ascending: true });
  if (error) {
    return NextResponse.json(
      { ok: false, error: "No labels are ready to print." },
      { status: 404 },
    );
  }

  const byOrder = new Map<string, Array<{ parcel_index: number; label_url: string | null }>>();
  for (const row of shipments ?? []) {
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
