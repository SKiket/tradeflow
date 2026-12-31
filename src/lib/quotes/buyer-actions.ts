import { touchCustomerLastActivity } from "@/lib/customers/last-activity";
import { ensureQuoteHiddenService } from "@/lib/quotes/hidden-service";
import { requireQuoteAccess } from "@/lib/quotes/access";
import { createAdminClient } from "@/lib/supabase/admin";

const CLOSED = new Set(["void", "expired", "declined", "booked", "cancelled", "draft"]);

export async function acceptQuote(input: {
  slug: string;
  quoteRef: string;
  token: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const access = await requireQuoteAccess(input);
  if (!access.ok) return access;
  if (CLOSED.has(access.quote.status) || access.quote.status !== "sent") {
    return { ok: false, status: 409, error: "This quote cannot be accepted." };
  }
  if (!access.shop.available) {
    return { ok: false, status: 409, error: "Booking is not available right now." };
  }
  const admin = createAdminClient();
  const hidden = await ensureQuoteHiddenService(admin, access.quote);
  if (!hidden.ok) return { ok: false, status: 500, error: hidden.error };
  if (access.quote.customer_id) {
    await touchCustomerLastActivity(admin, access.quote.customer_id);
  }
  return { ok: true };
}

export async function declineQuote(input: {
  slug: string;
  quoteRef: string;
  token: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const access = await requireQuoteAccess(input);
  if (!access.ok) return access;
  if (access.quote.status !== "sent") {
    return { ok: false, status: 409, error: "This quote cannot be declined." };
  }
  const admin = createAdminClient();
  const { data } = await admin
    .from("quotes")
    .update({
      status: "declined",
      declined_at: new Date().toISOString(),
    })
    .eq("id", access.quote.id)
    .eq("status", "sent")
    .select("id")
    .maybeSingle();
  if (!data) {
    return { ok: false, status: 409, error: "This quote cannot be declined." };
  }
  if (access.quote.customer_id) {
    await touchCustomerLastActivity(admin, access.quote.customer_id);
  }
  return { ok: true };
}
