import type { NextRequest } from "next/server";

import { runPackReminders } from "@/lib/cron/pack-reminders";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Remind sellers to pack paid delivery orders before cut-off, and again
 * the next dispatch morning if they are still late.
 * Authenticated by CRON_SHARED_SECRET. pg_cron: hourly at minute 10.
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "pack-reminders", async () => {
    const result = await runPackReminders(createAdminClient());
    console.info("[cron/pack-reminders] run complete", {
      shopsChecked: result.shopsChecked,
      reminder1Sent: result.reminder1Sent,
      reminder2Sent: result.reminder2Sent,
      ordersCovered: result.ordersCovered,
      notifyFailures: result.notifyFailures,
    });
    return result;
  });
}
