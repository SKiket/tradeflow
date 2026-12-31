import { NextResponse, type NextRequest } from "next/server";

import { declineQuote } from "@/lib/quotes/buyer-actions";
import { quoteRefParam } from "@/lib/quotes/quote-ref";
import { limitQuoteAccess } from "@/lib/rate-limit";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  let body: { ref?: unknown; t?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not decline that quote." }, { status: 400 });
  }
  const ref = quoteRefParam(body.ref);
  const token = typeof body.t === "string" ? body.t : "";
  const limited = await limitQuoteAccess(request, ref, "api");
  if (limited) return limited;
  const result = await declineQuote({ slug, quoteRef: ref, token });
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
