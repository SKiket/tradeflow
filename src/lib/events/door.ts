import { getBusinessSellerLanguage } from "@/lib/channels/templates/business-language";
import { hasDoorAccess } from "@/lib/events/tokens";
import { createAdminClient } from "@/lib/supabase/admin";

export type DoorEventView = {
  id: string;
  title: string;
  startsAt: string;
  doorLinkVersion: number;
  lang: "en" | "fr";
  checkedIn: number;
  total: number;
};

export async function loadDoorEvent(
  eventId: string,
  token: string,
): Promise<DoorEventView | null> {
  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, title, starts_at, door_link_version, business_id")
    .eq("id", eventId)
    .maybeSingle();
  if (!event) {
    await hasDoorAccess({ eventId, doorLinkVersion: 0, token });
    return null;
  }
  const version = Number(event.door_link_version ?? 0);
  const allowed = await hasDoorAccess({
    eventId,
    doorLinkVersion: version,
    token,
  });
  if (!allowed) return null;

  const { data: tickets } = await admin
    .from("tickets")
    .select("status")
    .eq("event_id", eventId)
    .in("status", ["valid", "checked_in"]);
  const rows = tickets ?? [];
  const checkedIn = rows.filter((row) => row.status === "checked_in").length;

  const lang = ((await getBusinessSellerLanguage(admin, event.business_id as string)) ??
    "en") as "en" | "fr";

  return {
    id: event.id as string,
    title: event.title as string,
    startsAt: event.starts_at as string,
    doorLinkVersion: version,
    lang: lang === "fr" ? "fr" : "en",
    checkedIn,
    total: rows.length,
  };
}
