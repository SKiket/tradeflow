import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import { customerExportFilename } from "@/lib/customers/csv-export";
import { loadCustomersCsv } from "@/lib/customers/export-load";
import { rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit/limits";

export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = await rateLimit(
    "customerExport",
    RATE_LIMITS.customerExport.limit,
    RATE_LIMITS.customerExport.windowSeconds,
    auth.user.id,
    request.headers,
  );
  if (!limited.allowed) {
    return tooManyRequests(limited.retryAfter, request.headers, "api");
  }

  const { business, error: businessError } = await resolveActiveOwnedBusiness(
    auth.supabase,
    auth.user.id,
  );
  if (businessError) {
    return NextResponse.json({ error: businessError }, { status: 500 });
  }
  if (!business) {
    return NextResponse.json({ error: "Business not found" }, { status: 404 });
  }

  const segment = request.nextUrl.searchParams.get("segment") ?? undefined;
  const q = request.nextUrl.searchParams.get("q") ?? "";
  const loaded = await loadCustomersCsv(auth.supabase, business.id, {
    segment,
    q,
  });
  if ("error" in loaded) {
    return NextResponse.json({ error: loaded.error }, { status: 500 });
  }

  const filename = customerExportFilename();
  return new NextResponse(loaded.csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
