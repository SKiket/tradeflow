import type { NextRequest } from "next/server";

import { runBookingReminders } from "@/lib/cron/booking-reminders";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Remind buyers about confirmed bookings starting in 23–25 hours.
 * Authenticated by CRON_SHARED_SECRET. pg_cron: every 15 minutes.
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "booking-reminders", async () => {
    const result = await runBookingReminders(createAdminClient());
    console.info("[cron/booking-reminders] run complete", result);
    return result;
  });
}
