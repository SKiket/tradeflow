import { NextResponse, type NextRequest } from "next/server";

import { requireUser } from "@/lib/api/auth";
import { resolveActiveOwnedBusiness } from "@/lib/auth/active-business";
import {
  marketingConsentLabel,
  recordMarketingOptIn,
  recordMarketingOptOut,
} from "@/lib/customers/consent";

type RouteParams = { params: Promise<{ customerId: string }> };

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { customerId } = await params;
  const auth = await requireUser(request);
  if (!auth.ok) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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

  let body: { optIn?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body.optIn !== "boolean") {
    return NextResponse.json({ error: "optIn must be true or false" }, { status: 400 });
  }

  const { data: customer, error: customerError } = await auth.supabase
    .from("customers")
    .select(
      "id, broadcast_opt_in, marketing_opted_in_at, marketing_consent_source, marketing_opted_out_at, deleted_at, anonymised_at",
    )
    .eq("id", customerId)
    .eq("business_id", business.id)
    .maybeSingle();

  if (customerError) {
    return NextResponse.json({ error: customerError.message }, { status: 500 });
  }
  if (!customer || customer.deleted_at || customer.anonymised_at) {
    return NextResponse.json({ error: "Customer not found" }, { status: 404 });
  }

  const result = body.optIn
    ? await recordMarketingOptIn(auth.supabase, customerId, "seller_manual")
    : await recordMarketingOptOut(auth.supabase, customerId);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  const { data: updated } = await auth.supabase
    .from("customers")
    .select(
      "broadcast_opt_in, marketing_opted_in_at, marketing_consent_source, marketing_opted_out_at",
    )
    .eq("id", customerId)
    .eq("business_id", business.id)
    .maybeSingle();

  return NextResponse.json({
    ok: true,
    label: updated
      ? marketingConsentLabel({
          broadcast_opt_in: updated.broadcast_opt_in as boolean | null,
          marketing_opted_in_at:
            (updated.marketing_opted_in_at as string | null) ?? null,
          marketing_consent_source:
            (updated.marketing_consent_source as string | null) ?? null,
          marketing_opted_out_at:
            (updated.marketing_opted_out_at as string | null) ?? null,
        })
      : null,
  });
}
