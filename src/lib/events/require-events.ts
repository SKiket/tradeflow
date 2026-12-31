import { redirect } from "next/navigation";

import { requireSeller } from "@/app/dashboard/require-seller";
import { isEventsEnabled } from "@/lib/events/feature-flag";

export async function requireEventsSeller() {
  const seller = await requireSeller();
  const { data } = await seller.supabase
    .from("businesses")
    .select("feature_flags, event_refund_cutoff_hours")
    .eq("id", seller.businessId)
    .maybeSingle();
  if (!isEventsEnabled(data?.feature_flags)) {
    redirect("/dashboard/settings");
  }
  return {
    ...seller,
    refundCutoffHours: Number(data?.event_refund_cutoff_hours ?? 48),
  };
}
