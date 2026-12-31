import type { NextRequest } from "next/server";

import { runCustomerAnonymise } from "@/lib/cron/customer-anonymise";
import { runCronJob } from "@/lib/cron/run";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * Anonymise customers inactive for 2 years. Authenticated by CRON_SHARED_SECRET.
 * pg_cron: Sunday 03:17 UTC. Safe to run twice; limited to 200 rows per run.
 */
export async function POST(request: NextRequest) {
  return runCronJob(request, "customer-anonymise", async () => {
    const result = await runCustomerAnonymise(createAdminClient());
    console.info("[cron/customer-anonymise] run complete", result);
    return {
      ...result,
      runSummary: `anonymised=${result.anonymised}`,
    };
  });
}
