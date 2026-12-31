import type { SupabaseClient } from "@supabase/supabase-js";

type QuoteServiceSource = {
  id: string;
  business_id: string;
  title: string;
  duration_minutes: number;
  total_pence: number;
  deposit_type: string;
  deposit_value: number;
  service_id: string | null;
};

function servicePayment(quote: QuoteServiceSource): {
  payment_mode: "full" | "deposit";
  deposit_type: "fixed" | "percent";
  deposit_value: number;
} {
  if (quote.total_pence <= 0) {
    return { payment_mode: "full", deposit_type: "percent", deposit_value: 0 };
  }
  if (quote.deposit_type === "fixed") {
    return {
      payment_mode: "deposit",
      deposit_type: "fixed",
      deposit_value: quote.deposit_value,
    };
  }
  if (quote.deposit_type === "percent") {
    return {
      payment_mode: "deposit",
      deposit_type: "percent",
      deposit_value: quote.deposit_value,
    };
  }
  // deposit_type none: services cannot store none. Due-now is taken from the quote.
  return { payment_mode: "deposit", deposit_type: "percent", deposit_value: 30 };
}

/**
 * Create the hidden one-off service for an accepted quote.
 * Idempotent: reuse quotes.service_id if it is already set.
 */
export async function ensureQuoteHiddenService(
  supabase: SupabaseClient,
  quote: QuoteServiceSource,
): Promise<{ ok: true; serviceId: string } | { ok: false; error: string }> {
  if (quote.service_id) {
    return { ok: true, serviceId: quote.service_id };
  }

  const pay = servicePayment(quote);
  const { data: created, error } = await supabase
    .from("services")
    .insert({
      business_id: quote.business_id,
      name: quote.title.slice(0, 80),
      duration_minutes: quote.duration_minutes,
      buffer_minutes: 0,
      price_pence: quote.total_pence,
      payment_mode: pay.payment_mode,
      deposit_type: pay.deposit_type,
      deposit_value: pay.deposit_value,
      active: true,
      quote_id: quote.id,
    })
    .select("id")
    .single();
  if (error || !created) {
    const { data: existing } = await supabase
      .from("quotes")
      .select("service_id")
      .eq("id", quote.id)
      .maybeSingle();
    if (existing?.service_id) {
      return { ok: true, serviceId: existing.service_id as string };
    }
    return { ok: false, error: error?.message ?? "Could not prepare this quote." };
  }

  const { data: claimed } = await supabase
    .from("quotes")
    .update({ service_id: created.id })
    .eq("id", quote.id)
    .is("service_id", null)
    .select("service_id")
    .maybeSingle();
  if (claimed?.service_id) {
    return { ok: true, serviceId: claimed.service_id as string };
  }

  await supabase.from("services").delete().eq("id", created.id);
  const { data: winner } = await supabase
    .from("quotes")
    .select("service_id")
    .eq("id", quote.id)
    .maybeSingle();
  if (winner?.service_id) {
    return { ok: true, serviceId: winner.service_id as string };
  }
  return { ok: false, error: "Could not prepare this quote." };
}
