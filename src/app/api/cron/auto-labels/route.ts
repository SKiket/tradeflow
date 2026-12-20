import type { NextRequest } from "next/server";

import { runAutoLabels } from "@/lib/cron/auto-labels";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Buy labels for packed orders at each shop's daily cut-off.
 * Authenticated by CRON_SHARED_SECRET. pg_cron: hourly at minute 5.
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "auto-labels", async () => {
    const result = await runAutoLabels(createAdminClient());
    console.info("[cron/auto-labels] run complete", {
      shopsChecked: result.shopsChecked,
      ordersTried: result.ordersTried,
      ordersBought: result.ordersBought,
      parcelsBought: result.parcelsBought,
      failures: result.failures,
      skippedByBudget: result.skippedByBudget,
    });
    return result;
  });
}
