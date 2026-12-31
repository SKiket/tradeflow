import { poundsToPence } from "@/lib/orders/display";
import { localInputToUtcIso } from "@/lib/bookings/seller-time";
import { EVENT_TIMEZONE } from "@/lib/events/types";

export type TicketTypeDraft = {
  id?: string;
  name: string;
  pricePounds: string;
  quantity: string;
  maxPerOrder: string;
};

export type EventDraft = {
  title: string;
  venue: string;
  description: string;
  startDate: string;
  startTime: string;
  endTime: string;
  ticketTypes: TicketTypeDraft[];
};

export type ParsedTicketType = {
  id?: string;
  name: string;
  price_pence: number;
  quantity: number;
  max_per_order: number;
  sort_order: number;
};

export type ParsedEvent = {
  title: string;
  venue: string | null;
  description: string | null;
  starts_at: string;
  ends_at: string | null;
  ticketTypes: ParsedTicketType[];
};

export function emptyTicketTypeDraft(): TicketTypeDraft {
  return {
    name: "",
    pricePounds: "0.00",
    quantity: "50",
    maxPerOrder: "6",
  };
}

export function parseEventDraft(
  draft: EventDraft,
): { ok: true; value: ParsedEvent } | { ok: false; error: string } {
  const title = draft.title.trim();
  if (!title || title.length > 120) {
    return { ok: false, error: "Enter a title of up to 120 characters." };
  }
  const venue = draft.venue.trim();
  if (venue.length > 200) {
    return { ok: false, error: "Venue can be at most 200 characters." };
  }
  const description = draft.description.trim();
  if (description.length > 2000) {
    return { ok: false, error: "Description can be at most 2000 characters." };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.startDate) || !/^\d{2}:\d{2}$/.test(draft.startTime)) {
    return { ok: false, error: "Enter a start date and time." };
  }
  const startsAt = localInputToUtcIso(draft.startDate, draft.startTime, EVENT_TIMEZONE);
  if (!startsAt) {
    return { ok: false, error: "That start time is not valid in Europe/London." };
  }
  let endsAt: string | null = null;
  if (draft.endTime.trim()) {
    if (!/^\d{2}:\d{2}$/.test(draft.endTime.trim())) {
      return { ok: false, error: "Enter an end time as HH:MM, or leave it blank." };
    }
    endsAt = localInputToUtcIso(draft.startDate, draft.endTime.trim(), EVENT_TIMEZONE);
    if (!endsAt) {
      return { ok: false, error: "That end time is not valid in Europe/London." };
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      return { ok: false, error: "End time must be after the start time." };
    }
  }

  if (!Array.isArray(draft.ticketTypes) || draft.ticketTypes.length < 1) {
    return { ok: false, error: "Add at least one ticket type." };
  }

  const ticketTypes: ParsedTicketType[] = [];
  for (const [index, row] of draft.ticketTypes.entries()) {
    const name = row.name.trim();
    if (!name || name.length > 80) {
      return { ok: false, error: "Each ticket type needs a name of up to 80 characters." };
    }
    const price = poundsToPence(row.pricePounds.trim() === "" ? "0" : row.pricePounds);
    if (price == null || price < 0) {
      return { ok: false, error: "Enter a ticket price of £0 or more." };
    }
    const quantity = Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      return { ok: false, error: "Ticket quantity must be at least 1." };
    }
    const maxPerOrder = Number(row.maxPerOrder || "6");
    if (!Number.isInteger(maxPerOrder) || maxPerOrder < 1 || maxPerOrder > 10) {
      return { ok: false, error: "Max per order must be between 1 and 10." };
    }
    ticketTypes.push({
      id: row.id,
      name,
      price_pence: price,
      quantity,
      max_per_order: maxPerOrder,
      sort_order: index,
    });
  }

  return {
    ok: true,
    value: {
      title,
      venue: venue || null,
      description: description || null,
      starts_at: startsAt,
      ends_at: endsAt,
      ticketTypes,
    },
  };
}

export function quantityBelowOccupied(
  nextQuantity: number,
  occupied: number,
): boolean {
  return nextQuantity < occupied;
}
