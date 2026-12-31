"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { eventsCopy } from "@/lib/events/copy";
import {
  emptyTicketTypeDraft,
  parseEventDraft,
  type EventDraft,
  type TicketTypeDraft,
} from "@/lib/events/input";

export function EventForm({
  lang,
  eventId,
  initial,
}: {
  lang: "en" | "fr";
  eventId?: string;
  initial: EventDraft;
}) {
  const copy = eventsCopy(lang);
  const router = useRouter();
  const [draft, setDraft] = useState<EventDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function updateType(index: number, patch: Partial<TicketTypeDraft>) {
    setDraft((current) => ({
      ...current,
      ticketTypes: current.ticketTypes.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    }));
  }

  async function save() {
    const parsed = parseEventDraft(draft);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    setError(null);
    const response = await fetch(
      eventId ? `/api/dashboard/events/${eventId}` : "/api/dashboard/events",
      {
        method: eventId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      },
    );
    const json = (await response.json().catch(() => ({}))) as {
      eventId?: string;
      error?: string;
    };
    setSaving(false);
    if (!response.ok || !json.eventId) {
      setError(json.error || "Could not save the event.");
      return;
    }
    router.push(`/dashboard/events/${json.eventId}`);
    router.refresh();
  }

  return (
    <form
      className="max-w-lg space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {error ? (
        <p className="text-sm text-destructive" data-event-error>
          {error}
        </p>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor="event-title">{copy.titleLabel}</Label>
        <Input
          id="event-title"
          className="min-h-11"
          value={draft.title}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="event-venue">{copy.venue}</Label>
        <Input
          id="event-venue"
          className="min-h-11"
          value={draft.venue}
          onChange={(e) => setDraft({ ...draft, venue: e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="event-description">{copy.description}</Label>
        <textarea
          id="event-description"
          maxLength={2000}
          className="flex min-h-20 w-full rounded-lg border px-3 py-2 text-sm"
          value={draft.description}
          onChange={(e) => setDraft({ ...draft, description: e.target.value })}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="event-date">{copy.startDate}</Label>
          <Input
            id="event-date"
            type="date"
            className="min-h-11"
            value={draft.startDate}
            onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="event-start">{copy.startTime}</Label>
          <Input
            id="event-start"
            type="time"
            className="min-h-11"
            value={draft.startTime}
            onChange={(e) => setDraft({ ...draft, startTime: e.target.value })}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="event-end">{copy.endTime}</Label>
        <Input
          id="event-end"
          type="time"
          className="min-h-11"
          value={draft.endTime}
          onChange={(e) => setDraft({ ...draft, endTime: e.target.value })}
        />
      </div>
      <div className="space-y-3">
        <p className="text-sm font-medium">{copy.ticketTypes}</p>
        {draft.ticketTypes.map((row, index) => (
          <div key={row.id ?? `new-${index}`} className="space-y-2 rounded-xl border p-3">
            <div className="space-y-1.5">
              <Label htmlFor={`type-name-${index}`}>{copy.typeName}</Label>
              <Input
                id={`type-name-${index}`}
                className="min-h-11"
                value={row.name}
                onChange={(e) => updateType(index, { name: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor={`type-price-${index}`}>{copy.price}</Label>
                <Input
                  id={`type-price-${index}`}
                  className="min-h-11"
                  value={row.pricePounds}
                  onChange={(e) => updateType(index, { pricePounds: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`type-qty-${index}`}>{copy.quantity}</Label>
                <Input
                  id={`type-qty-${index}`}
                  className="min-h-11"
                  value={row.quantity}
                  onChange={(e) => updateType(index, { quantity: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`type-max-${index}`}>{copy.maxPerOrder}</Label>
                <Input
                  id={`type-max-${index}`}
                  className="min-h-11"
                  value={row.maxPerOrder}
                  onChange={(e) => updateType(index, { maxPerOrder: e.target.value })}
                />
              </div>
            </div>
            {draft.ticketTypes.length > 1 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setDraft({
                    ...draft,
                    ticketTypes: draft.ticketTypes.filter((_, i) => i !== index),
                  })
                }
              >
                {copy.remove}
              </Button>
            ) : null}
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            setDraft({
              ...draft,
              ticketTypes: [...draft.ticketTypes, emptyTicketTypeDraft()],
            })
          }
        >
          {copy.addType}
        </Button>
      </div>
      <Button type="submit" className="min-h-11" disabled={saving}>
        {copy.save}
      </Button>
    </form>
  );
}
