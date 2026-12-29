import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";

import { countHit, rateLimitDisabled } from "@/lib/rate-limit";
import { RATE_LIMIT_KEY_PART_MAX, RATE_LIMITS } from "@/lib/rate-limit/limits";

export function webhookWatchKey(source: "whatsapp" | "shippo", number = ""): string {
  return `${source}:${number.replace(/^whatsapp:/i, "").trim().slice(0, RATE_LIMIT_KEY_PART_MAX)}`;
}

/** Count one webhook event and warn at most once an hour when over the threshold. */
export async function countWebhook(id: string): Promise<boolean> {
  try {
    const watch = RATE_LIMITS.webhookWatch;
    const seen = await countHit(`webhookWatch:${id}`, watch.limit, watch.windowSeconds);
    if (seen.allowed) return false;
    const warn = RATE_LIMITS.webhookWarn;
    const once = await countHit(`webhookWarn:${id}`, warn.limit, warn.windowSeconds);
    if (!once.allowed) return false;
    Sentry.captureMessage("webhook_volume_high", {
      level: "warning",
      tags: { webhook_source: id.split(":")[0] },
      extra: { threshold_per_minute: watch.limit },
    });
    return true;
  } catch {
    return false;
  }
}

/** Observability only. Runs after the response and never blocks a webhook. */
export function watchWebhook(source: "whatsapp" | "shippo", number = ""): void {
  try {
    if (rateLimitDisabled()) return;
    const id = webhookWatchKey(source, number);
    after(() => countWebhook(id).then(() => undefined));
  } catch {
    // Outside a request scope there is nothing to schedule.
  }
}
