"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { mergeBookingsFlag } from "@/lib/bookings/feature-flag";
import { createClient } from "@/lib/supabase/client";

export function BookingsToggle({
  businessId,
  enabled,
  label,
  hint,
}: {
  businessId: string;
  enabled: boolean;
  label: string;
  hint: string;
}) {
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function toggle(next: boolean) {
    setSaving(true);
    setError(null);
    const supabase = createClient();
    const { data, error: readError } = await supabase
      .from("businesses")
      .select("feature_flags")
      .eq("id", businessId)
      .maybeSingle();
    if (readError) {
      setSaving(false);
      setError(readError.message);
      return;
    }
    const { error: updateError } = await supabase
      .from("businesses")
      .update({ feature_flags: mergeBookingsFlag(data?.feature_flags, next) })
      .eq("id", businessId);
    setSaving(false);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setOn(next);
    router.refresh();
  }

  return (
    <section className="rounded-xl border p-4">
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          checked={on}
          disabled={saving}
          onChange={(event) => void toggle(event.target.checked)}
        />
        {label}
      </label>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
    </section>
  );
}
