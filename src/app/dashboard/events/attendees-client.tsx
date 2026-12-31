"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { eventsCopy } from "@/lib/events/copy";
import { createClient } from "@/lib/supabase/client";

export type AttendeeRow = {
  id: string;
  ref: string;
  holder_name: string;
  phone_masked: string;
  type_name: string;
  status: string;
};

export function AttendeesClient({
  lang,
  businessId,
  userId,
  attendees,
}: {
  lang: "en" | "fr";
  businessId: string;
  userId: string;
  attendees: AttendeeRow[];
}) {
  const copy = eventsCopy(lang);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return attendees;
    return attendees.filter(
      (row) =>
        row.holder_name.toLowerCase().includes(q) ||
        row.ref.toLowerCase().includes(q),
    );
  }, [attendees, query]);

  const counts = {
    valid: attendees.filter((row) => row.status === "valid").length,
    checked_in: attendees.filter((row) => row.status === "checked_in").length,
    refunded: attendees.filter((row) => row.status === "refunded").length,
    cancelled: attendees.filter((row) => row.status === "cancelled").length,
  };

  async function checkIn(ref: string) {
    setError(null);
    const { data, error: rpcError } = await createClient().rpc("check_in_ticket", {
      p_business_id: businessId,
      p_ref: ref,
      p_user: userId,
    });
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.result !== "ok" && row?.result !== "already_checked_in") {
      setError(copy.notValid);
      return;
    }
    router.refresh();
  }

  function statusLabel(status: string): string {
    if (status === "checked_in") return copy.checkedIn;
    if (status === "refunded") return copy.refunded;
    if (status === "held") return copy.held;
    if (status === "cancelled") return copy.cancelled;
    return copy.valid;
  }

  return (
    <div className="space-y-4">
      <p className="font-sans text-sm tabular-nums">
        {copy.valid} {counts.valid} · {copy.checkedIn} {counts.checked_in} · {copy.refunded}{" "}
        {counts.refunded} · {copy.cancelled} {counts.cancelled}
      </p>
      <Input
        className="min-h-11"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={copy.searchAttendees}
        aria-label={copy.searchAttendees}
      />
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.noAttendees}</p>
      ) : (
        <ul className="space-y-2">
          {filtered.map((row) => (
            <li key={row.id} className="rounded-xl border p-3">
              <p className="font-medium">{row.holder_name}</p>
              <p className="font-sans text-sm tabular-nums text-muted-foreground">
                {row.phone_masked} · {row.type_name} · {row.ref}
              </p>
              <p className="text-sm">{statusLabel(row.status)}</p>
              {row.status === "valid" ? (
                <Button
                  type="button"
                  className="mt-2 min-h-11"
                  onClick={() => void checkIn(row.ref)}
                >
                  {copy.checkIn}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
