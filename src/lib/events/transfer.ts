import { findOrCreateCustomer } from "@/lib/channels/normaliser";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import { sendTicketTransferred } from "@/lib/events/messages";
import { parseBuyerPhone } from "@/lib/storefront/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveLang } from "@/lib/i18n";

export async function transferBuyerTicket(input: {
  ticketId: string;
  toName: string;
  toPhone: string;
  toLang?: string | null;
}): Promise<
  | { ok: true; version: number }
  | { ok: false; status: number; error: string }
> {
  const lang = resolveLang(input.toLang);
  const copy = ticketBuyerCopy(lang);
  const name = input.toName.trim();
  const phone = parseBuyerPhone(input.toPhone);
  if (!name || name.length > 80 || !phone.ok) {
    return { ok: false, status: 400, error: copy.invalidBuyer };
  }

  const admin = createAdminClient();
  const { data: ticket } = await admin
    .from("tickets")
    .select("id, holder_name, status, business_id")
    .eq("id", input.ticketId)
    .maybeSingle();
  if (!ticket) return { ok: false, status: 404, error: copy.invalidLink };
  const fromName = (ticket.holder_name as string) || "Someone";

  const { data, error } = await admin.rpc("transfer_ticket", {
    p_ticket_id: input.ticketId,
    p_to_name: name,
    p_to_phone: phone.e164,
    p_to_lang: lang,
  });
  if (error) {
    const message = error.message ?? "";
    if (message.includes("transfer_limit")) {
      return { ok: false, status: 409, error: copy.transferLimit };
    }
    if (message.includes("event_closed")) {
      return { ok: false, status: 409, error: copy.eventClosed };
    }
    return { ok: false, status: 409, error: copy.notValid };
  }

  await findOrCreateCustomer(admin, {
    businessId: ticket.business_id as string,
    phoneE164: phone.e164,
    name,
  });

  try {
    await sendTicketTransferred({
      ticketId: input.ticketId,
      fromName,
    });
  } catch (caught) {
    console.error("[tickets] transfer message failed", {
      ticketId: input.ticketId,
      error: caught instanceof Error ? caught.message : String(caught),
    });
  }

  return { ok: true, version: Number(data) };
}
