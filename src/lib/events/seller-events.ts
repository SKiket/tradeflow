import type { SupabaseClient } from "@supabase/supabase-js";

import { eventHasSales, occupiedForTicketType } from "@/lib/events/capacity";
import { eventsCopy } from "@/lib/events/copy";
import {
  parseEventDraft,
  quantityBelowOccupied,
  type EventDraft,
} from "@/lib/events/input";

export async function saveSellerEvent(
  supabase: SupabaseClient,
  params: {
    businessId: string;
    eventId?: string;
    draft: EventDraft;
  },
): Promise<{ ok: true; eventId: string } | { ok: false; error: string; status: number }> {
  const parsed = parseEventDraft(params.draft);
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 };

  let eventId = params.eventId;
  if (eventId) {
    const { data: existing } = await supabase
      .from("events")
      .select("id, status")
      .eq("id", eventId)
      .eq("business_id", params.businessId)
      .maybeSingle();
    if (!existing) return { ok: false, error: "Event not found.", status: 404 };
    if (existing.status === "cancelled") {
      return { ok: false, error: "A cancelled event cannot be edited.", status: 409 };
    }
    for (const type of parsed.value.ticketTypes) {
      if (!type.id) continue;
      const occupied = await occupiedForTicketType(supabase, type.id);
      if (quantityBelowOccupied(type.quantity, occupied)) {
        return {
          ok: false,
          error: eventsCopy("en").quantityBelowSold,
          status: 409,
        };
      }
    }
    const { error } = await supabase
      .from("events")
      .update({
        title: parsed.value.title,
        venue: parsed.value.venue,
        description: parsed.value.description,
        starts_at: parsed.value.starts_at,
        ends_at: parsed.value.ends_at,
      })
      .eq("id", eventId)
      .eq("business_id", params.businessId);
    if (error) return { ok: false, error: error.message, status: 400 };
  } else {
    const { data, error } = await supabase
      .from("events")
      .insert({
        business_id: params.businessId,
        title: parsed.value.title,
        venue: parsed.value.venue,
        description: parsed.value.description,
        starts_at: parsed.value.starts_at,
        ends_at: parsed.value.ends_at,
        status: "draft",
      })
      .select("id")
      .single();
    if (error || !data) {
      return { ok: false, error: error?.message ?? "Could not save the event.", status: 400 };
    }
    eventId = data.id as string;
  }

  const { data: existingTypes } = await supabase
    .from("ticket_types")
    .select("id, archived_at")
    .eq("event_id", eventId)
    .eq("business_id", params.businessId);
  const keepIds = new Set(
    parsed.value.ticketTypes.map((row) => row.id).filter((id): id is string => Boolean(id)),
  );

  for (const type of parsed.value.ticketTypes) {
    if (type.id) {
      const { error } = await supabase
        .from("ticket_types")
        .update({
          name: type.name,
          price_pence: type.price_pence,
          quantity: type.quantity,
          max_per_order: type.max_per_order,
          sort_order: type.sort_order,
          archived_at: null,
        })
        .eq("id", type.id)
        .eq("event_id", eventId)
        .eq("business_id", params.businessId);
      if (error) return { ok: false, error: error.message, status: 400 };
    } else {
      const { error } = await supabase.from("ticket_types").insert({
        event_id: eventId,
        business_id: params.businessId,
        name: type.name,
        price_pence: type.price_pence,
        quantity: type.quantity,
        max_per_order: type.max_per_order,
        sort_order: type.sort_order,
      });
      if (error) return { ok: false, error: error.message, status: 400 };
    }
  }

  for (const row of existingTypes ?? []) {
    if (keepIds.has(row.id as string) || row.archived_at) continue;
    const occupied = await occupiedForTicketType(supabase, row.id as string);
    if (occupied > 0) {
      const { error } = await supabase
        .from("ticket_types")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("business_id", params.businessId);
      if (error) return { ok: false, error: error.message, status: 400 };
    } else {
      const { error } = await supabase
        .from("ticket_types")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("business_id", params.businessId);
      if (error) return { ok: false, error: error.message, status: 400 };
    }
  }

  return { ok: true, eventId: eventId! };
}

export async function publishSellerEvent(
  supabase: SupabaseClient,
  businessId: string,
  eventId: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data: event } = await supabase
    .from("events")
    .select("id, status, starts_at")
    .eq("id", eventId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!event) return { ok: false, error: "Event not found.", status: 404 };
  if (event.status !== "draft") {
    return { ok: false, error: "Only a draft can be published.", status: 409 };
  }
  const { count } = await supabase
    .from("ticket_types")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .is("archived_at", null);
  if ((count ?? 0) < 1 || Date.parse(event.starts_at as string) <= Date.now()) {
    return { ok: false, error: eventsCopy("en").needTypeAndFuture, status: 409 };
  }
  const { error } = await supabase
    .from("events")
    .update({ status: "published" })
    .eq("id", eventId)
    .eq("business_id", businessId);
  if (error) return { ok: false, error: error.message, status: 400 };
  return { ok: true };
}

export async function unpublishSellerEvent(
  supabase: SupabaseClient,
  businessId: string,
  eventId: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data: event } = await supabase
    .from("events")
    .select("id, status")
    .eq("id", eventId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (!event) return { ok: false, error: "Event not found.", status: 404 };
  if (event.status !== "published") {
    return { ok: false, error: "Only an on-sale event can be unpublished.", status: 409 };
  }
  if (await eventHasSales(supabase, eventId)) {
    return { ok: false, error: eventsCopy("en").cannotUnpublish, status: 409 };
  }
  const { error } = await supabase
    .from("events")
    .update({ status: "draft" })
    .eq("id", eventId)
    .eq("business_id", businessId);
  if (error) return { ok: false, error: error.message, status: 400 };
  return { ok: true };
}
