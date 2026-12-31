import type { NextRequest } from "next/server";

import { runEventCancellationRefundsJob } from "@/lib/cron/event-cancellation-refunds";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Finish refunds for cancelled events that did not complete in the seller request.
 * Authenticated by CRON_SHARED_SECRET. Schedule: every 15 minutes (not created here).
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "event-cancellation-refunds", async () => {
    const result = await runEventCancellationRefundsJob(createAdminClient());
    console.info("[cron/event-cancellation-refunds] run complete", result);
    return result;
  });
}
