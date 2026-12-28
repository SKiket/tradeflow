import type { NextRequest } from "next/server";

import { runCollectionReminders } from "@/lib/cron/collection-reminders";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Remind buyers before collect_by, then ask the seller what to do after it
 * passes. Never cancels or refunds. Authenticated by CRON_SHARED_SECRET.
 * pg_cron: hourly at minute 15.
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "collection-reminders", async () => {
    const result = await runCollectionReminders(createAdminClient());
    console.info("[cron/collection-reminders] run complete", {
      shopsChecked: result.shopsChecked,
      remindersSent: result.remindersSent,
      overdueSent: result.overdueSent,
      skippedUnapproved: result.skippedUnapproved,
      failures: result.failures,
    });
    return result;
  });
}
