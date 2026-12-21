import type { NextRequest } from "next/server";

import { runPackReminders } from "@/lib/cron/pack-reminders";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Remind sellers to pack paid delivery orders before cut-off, and again
 * the next dispatch morning if they are still late. Also tell the buyer
 * when a paid delivery order is late, and refresh the buyer estimate.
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
      lateNoticesSent: result.lateNoticesSent,
      lateNoticeFailures: result.lateNoticeFailures,
      estimatesRefreshed: result.estimatesRefreshed,
      runSummary: result.runSummary,
    });
    return { ...result, runSummary: result.runSummary ?? null };
  });
}
