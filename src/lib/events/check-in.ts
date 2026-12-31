import type { SupabaseClient } from "@supabase/supabase-js";

import { parseTicketScan, ticketQrCodeMatches } from "@/lib/events/tokens";
import { createAdminClient } from "@/lib/supabase/admin";

export type CheckInOutcome = {
  result: string;
  holder_name: string | null;
  ticket_type_name: string | null;
};

function rowOf(data: unknown): CheckInOutcome {
  const row = (Array.isArray(data) ? data[0] : data) as CheckInOutcome | undefined;
  return (
    row ?? { result: "not_found", holder_name: null, ticket_type_name: null }
  );
}

/**
 * If the payload includes a QR code, it must match the ticket's CURRENT
 * access_token_version. A mismatch is stale_code and nothing is checked in.
 * A typed ref with no code skips this check (see parseTicketScan).
 */
export async function staleQrResult(
  payload: unknown,
  supabase: SupabaseClient = createAdminClient(),
): Promise<CheckInOutcome | { ref: string }> {
  const parsed = parseTicketScan(payload);
  if (!parsed) {
    return { result: "not_found", holder_name: null, ticket_type_name: null };
  }
  if (!parsed.code) return { ref: parsed.ref };

  const { data: ticket } = await supabase
    .from("tickets")
    .select("ref, access_token_version, holder_name, ticket_type_id")
    .eq("ref", parsed.ref)
    .maybeSingle();
  if (!ticket) {
    return { result: "not_found", holder_name: null, ticket_type_name: null };
  }
  const version = Number(ticket.access_token_version);
  if (!ticketQrCodeMatches(parsed.ref, version, parsed.code)) {
    return { result: "stale_code", holder_name: null, ticket_type_name: null };
  }
  return { ref: parsed.ref };
}

export async function ownerCheckIn(input: {
  supabase: SupabaseClient;
  eventId: string;
  userId: string;
  payload: unknown;
}): Promise<CheckInOutcome> {
  const ready = await staleQrResult(input.payload);
  if ("result" in ready) return ready;
  const { data, error } = await input.supabase.rpc("check_in_ticket_for_event", {
    p_event_id: input.eventId,
    p_ref: ready.ref,
    p_user: input.userId,
  });
  if (error) {
    return { result: "not_valid", holder_name: null, ticket_type_name: null };
  }
  return rowOf(data);
}

export async function ownerUndoCheckIn(input: {
  supabase: SupabaseClient;
  eventId: string;
  userId: string;
  payload: unknown;
}): Promise<CheckInOutcome> {
  const parsed = parseTicketScan(input.payload);
  if (!parsed) {
    return { result: "not_found", holder_name: null, ticket_type_name: null };
  }
  const { data, error } = await input.supabase.rpc("undo_check_in_ticket", {
    p_event_id: input.eventId,
    p_ref: parsed.ref,
    p_user: input.userId,
  });
  if (error) {
    return { result: "not_checked_in", holder_name: null, ticket_type_name: null };
  }
  return rowOf(data);
}

export async function doorCheckIn(input: {
  eventId: string;
  payload: unknown;
}): Promise<CheckInOutcome> {
  const ready = await staleQrResult(input.payload);
  if ("result" in ready) return ready;
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("door_check_in_ticket", {
    p_event_id: input.eventId,
    p_ref: ready.ref,
  });
  if (error) {
    return { result: "not_valid", holder_name: null, ticket_type_name: null };
  }
  return rowOf(data);
}
