import type { SupabaseClient } from "@supabase/supabase-js";

import { findOrCreateCustomer } from "@/lib/channels/normaliser";
import { touchCustomerLastActivity } from "@/lib/customers/last-activity";
import { expireSentQuotesForBusiness } from "@/lib/quotes/expire";
import { parseQuoteDraft } from "@/lib/quotes/parse-draft";
import { generateQuoteRef } from "@/lib/quotes/quote-ref";
import { addDaysIso, type QuoteDraftInput } from "@/lib/quotes/types";

async function replaceLines(
  supabase: SupabaseClient,
  quoteId: string,
  lines: { description: string; quantity: number; unitPricePence: number }[],
): Promise<string | null> {
  const { error: delError } = await supabase.from("quote_lines").delete().eq("quote_id", quoteId);
  if (delError) return delError.message;
  const { error } = await supabase.from("quote_lines").insert(
    lines.map((line, index) => ({
      quote_id: quoteId,
      position: index,
      description: line.description,
      quantity: line.quantity,
      unit_price_pence: line.unitPricePence,
    })),
  );
  return error?.message ?? null;
}

async function resolveCustomer(
  admin: SupabaseClient,
  businessId: string,
  customerId: string | null,
  name: string,
  phone: string,
): Promise<{ ok: true; customerId: string } | { ok: false; error: string }> {
  if (customerId) {
    const { data } = await admin
      .from("customers")
      .select("id")
      .eq("id", customerId)
      .eq("business_id", businessId)
      .is("deleted_at", null)
      .maybeSingle();
    if (data?.id) return { ok: true, customerId: data.id as string };
  }
  const found = await findOrCreateCustomer(admin, {
    businessId,
    phoneE164: phone,
    name,
    channel: "booking",
  });
  if (found.status !== "ok") return { ok: false, error: "Could not save the customer." };
  return { ok: true, customerId: found.customerId };
}

export async function saveQuoteDraft(input: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  businessId: string;
  quoteId?: string | null;
  draft: QuoteDraftInput;
}): Promise<{ ok: true; quoteId: string } | { ok: false; error: string; status: number }> {
  const parsed = parseQuoteDraft(input.draft);
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 };

  const customer = await resolveCustomer(
    input.admin,
    input.businessId,
    parsed.value.customerId,
    parsed.value.buyerName,
    parsed.value.buyerPhoneE164,
  );
  if (!customer.ok) return { ok: false, error: customer.error, status: 500 };

  const now = new Date();
  const patch = {
    customer_id: customer.customerId,
    title: parsed.value.title,
    notes: parsed.value.notes,
    duration_minutes: parsed.value.durationMinutes,
    deposit_type: parsed.value.depositType,
    deposit_value: parsed.value.depositValue,
    total_pence: parsed.value.totalPence,
    valid_until: addDaysIso(now, parsed.value.validDays),
    buyer_name: parsed.value.buyerName,
    buyer_phone_e164: parsed.value.buyerPhoneE164,
    buyer_lang: parsed.value.buyerLang,
  };

  if (input.quoteId) {
    const { data: existing } = await input.supabase
      .from("quotes")
      .select("id, status")
      .eq("id", input.quoteId)
      .eq("business_id", input.businessId)
      .maybeSingle();
    if (!existing) return { ok: false, error: "Quote not found.", status: 404 };
    if (existing.status !== "draft") {
      return { ok: false, error: "Only a draft quote can be edited.", status: 409 };
    }
    const { error } = await input.supabase
      .from("quotes")
      .update(patch)
      .eq("id", input.quoteId)
      .eq("status", "draft");
    if (error) return { ok: false, error: error.message, status: 400 };
    const lineError = await replaceLines(input.supabase, input.quoteId, parsed.value.lines);
    if (lineError) return { ok: false, error: lineError, status: 400 };
    await touchCustomerLastActivity(input.admin, customer.customerId);
    return { ok: true, quoteId: input.quoteId };
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const quoteRef = generateQuoteRef();
    const { data, error } = await input.supabase
      .from("quotes")
      .insert({
        business_id: input.businessId,
        quote_ref: quoteRef,
        status: "draft",
        version: 1,
        ...patch,
      })
      .select("id")
      .single();
    if (!error && data) {
      const lineError = await replaceLines(input.supabase, data.id as string, parsed.value.lines);
      if (lineError) return { ok: false, error: lineError, status: 400 };
      await touchCustomerLastActivity(input.admin, customer.customerId);
      return { ok: true, quoteId: data.id as string };
    }
    if (!/quote_ref|duplicate key/i.test(error?.message ?? "")) {
      return { ok: false, error: error?.message ?? "Could not save the quote.", status: 400 };
    }
  }
  return { ok: false, error: "Could not create a quote reference.", status: 500 };
}

export async function voidQuote(input: {
  supabase: SupabaseClient;
  businessId: string;
  quoteId: string;
}): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data } = await input.supabase
    .from("quotes")
    .update({ status: "void" })
    .eq("id", input.quoteId)
    .eq("business_id", input.businessId)
    .in("status", ["draft", "sent", "expired"])
    .select("id")
    .maybeSingle();
  if (!data) return { ok: false, error: "This quote cannot be voided.", status: 409 };
  return { ok: true };
}

export async function reviseQuote(input: {
  supabase: SupabaseClient;
  admin: SupabaseClient;
  businessId: string;
  quoteId: string;
}): Promise<{ ok: true; quoteId: string } | { ok: false; error: string; status: number }> {
  await expireSentQuotesForBusiness(input.admin, input.businessId);
  const { data: old } = await input.supabase
    .from("quotes")
    .select(
      "id, status, version, customer_id, title, notes, duration_minutes, deposit_type, deposit_value, total_pence, valid_until, buyer_name, buyer_phone_e164, buyer_lang, created_at",
    )
    .eq("id", input.quoteId)
    .eq("business_id", input.businessId)
    .maybeSingle();
  if (!old) return { ok: false, error: "Quote not found.", status: 404 };
  if (old.status !== "sent" && old.status !== "expired") {
    return { ok: false, error: "Only a sent quote can be revised.", status: 409 };
  }

  const { data: claimed } = await input.supabase
    .from("quotes")
    .update({ status: "void" })
    .eq("id", old.id)
    .in("status", ["sent", "expired"])
    .select("id")
    .maybeSingle();
  if (!claimed) return { ok: false, error: "This quote cannot be revised.", status: 409 };

  const { data: lines } = await input.supabase
    .from("quote_lines")
    .select("description, quantity, unit_price_pence, position")
    .eq("quote_id", old.id)
    .order("position", { ascending: true });

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { data: created, error } = await input.supabase
      .from("quotes")
      .insert({
        business_id: input.businessId,
        customer_id: old.customer_id,
        quote_ref: generateQuoteRef(),
        version: Number(old.version) + 1,
        replaces_quote_id: old.id,
        status: "draft",
        title: old.title,
        notes: old.notes,
        duration_minutes: old.duration_minutes,
        deposit_type: old.deposit_type,
        deposit_value: old.deposit_value,
        total_pence: old.total_pence,
        valid_until: old.valid_until,
        buyer_name: old.buyer_name,
        buyer_phone_e164: old.buyer_phone_e164,
        buyer_lang: old.buyer_lang,
      })
      .select("id")
      .single();
    if (!error && created) {
      if (lines && lines.length > 0) {
        const { error: lineError } = await input.supabase.from("quote_lines").insert(
          lines.map((line) => ({
            quote_id: created.id,
            position: line.position,
            description: line.description,
            quantity: line.quantity,
            unit_price_pence: line.unit_price_pence,
          })),
        );
        if (lineError) return { ok: false, error: lineError.message, status: 400 };
      }
      return { ok: true, quoteId: created.id as string };
    }
    if (!/quote_ref|duplicate key/i.test(error?.message ?? "")) {
      return { ok: false, error: error?.message ?? "Could not revise the quote.", status: 400 };
    }
  }
  return { ok: false, error: "Could not create a quote reference.", status: 500 };
}

export function validDaysFromQuote(quote: {
  valid_until: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}, fallback: number): 7 | 14 | 30 {
  const start = Date.parse(quote.updated_at || quote.created_at || "");
  const end = Date.parse(quote.valid_until || "");
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    const days = Math.round((end - start) / (24 * 60 * 60 * 1000));
    if (days === 7 || days === 14 || days === 30) return days;
  }
  if (fallback === 7 || fallback === 30) return fallback;
  return 14;
}
