import type { NextRequest } from "next/server";

import { runShippoTrackingPoll } from "@/lib/cron/shippo-poll";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Backup Shippo tracking poll for DISPATCHED orders with stale/missing
 * tracking_status (missed track_updated webhooks).
 * Authenticated by CRON_SHARED_SECRET. pg_cron: every 6 hours.
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "shippo-poll", async () => {
    const result = await runShippoTrackingPoll(createAdminClient());
    console.info("[cron/shippo-poll] run complete", {
      considered: result.considered,
      polled: result.polled,
      skipped: result.skipped,
      errors: result.errors.length,
    });
    return {
      considered: result.considered,
      polled: result.polled,
      skipped: result.skipped,
      results: result.results,
      errors: result.errors,
    };
  });
}
