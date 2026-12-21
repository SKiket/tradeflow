/**
 * Monthly per-shop WhatsApp message usage and estimated cost.
 * Read-only SELECT. Prints shop name and slug only — never phones or message text.
 *
 *   npm run report:message-costs
 *   npm run report:message-costs -- --month=2026-12 --csv=reports/message-costs.csv
 *   npm run report:message-costs -- --twilio-fee=0.005 --meta-utility=0.02 --meta-service=0.03
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeShopMessageCost,
  countShopMessages,
  londonMonthBounds,
  parseReportMonth,
  type CostLine,
  type MessageCostRow,
} from "../src/lib/costs/message-cost.ts";
import {
  MESSAGING_RATES,
  type MessagingRates,
} from "../src/lib/costs/messaging-rates.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { fetchAllRows } from "../src/lib/supabase/fetch-all.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split(
    "\n",
  )) {
    const tline = line.trim();
    if (!tline || tline.startsWith("#")) continue;
    const eq = tline.indexOf("=");
    if (eq === -1) continue;
    let v = tline.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[tline.slice(0, eq)] = v;
  }
  return env;
}

const fileEnv = loadEnv();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function parseRateFlag(name: string): number | undefined {
  const raw = argValue(name);
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid --${name}=${raw}`);
  }
  return n;
}

function money(value: CostLine | number | "partial"): string {
  if (value === "rate not set" || value === "partial") return value;
  return value.toFixed(4);
}

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

type ShopRow = {
  id: string;
  name: string;
  slug: string;
  whatsapp_phone_e164: string | null;
};

async function main() {
  const month = parseReportMonth(argValue("month"));
  const { startIso, endIso } = londonMonthBounds(month);
  const rates: MessagingRates = {
    ...MESSAGING_RATES,
    twilioFeePerMessageGbp:
      parseRateFlag("twilio-fee") ?? MESSAGING_RATES.twilioFeePerMessageGbp,
    metaUtilityTemplateRateGbp:
      parseRateFlag("meta-utility") ?? MESSAGING_RATES.metaUtilityTemplateRateGbp,
    metaServiceRateGbp:
      parseRateFlag("meta-service") ?? MESSAGING_RATES.metaServiceRateGbp,
  };

  const admin = createAdminClient();
  const shopsResult = await fetchAllRows<ShopRow>((from, to) =>
    admin
      .from("businesses")
      .select("id, name, slug, whatsapp_phone_e164")
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (shopsResult.error) throw new Error(shopsResult.error);

  const messagesResult = await fetchAllRows<MessageCostRow>((from, to) =>
    admin
      .from("messages")
      .select(
        "business_id, direction, send_mode, template_key, delivery_status, delivery_audience, created_at",
      )
      .gte("created_at", startIso)
      .lt("created_at", endIso)
      .order("id", { ascending: true })
      .range(from, to),
  );
  if (messagesResult.error) throw new Error(messagesResult.error);

  const byShop = new Map<string, MessageCostRow[]>();
  for (const row of messagesResult.rows) {
    const list = byShop.get(row.business_id) ?? [];
    list.push(row);
    byShop.set(row.business_id, list);
  }

  const header = [
    "shop",
    "slug",
    "inbound",
    "freeform_buyer",
    "freeform_seller",
    "templates",
    "failed_outbound",
    "twilio_gbp",
    "meta_templates_gbp",
    "meta_service_gbp",
    "rental_gbp",
    "total_gbp",
  ];

  const table: string[][] = [header];
  const totals = {
    inbound: 0,
    freeformBuyer: 0,
    freeformSeller: 0,
    templates: 0,
    failed: 0,
    knownTotal: 0,
    partial: false,
  };
  const missing = new Set<string>();

  const shops = [...shopsResult.rows].sort((a, b) =>
    a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug),
  );

  for (const shop of shops) {
    const counts = countShopMessages(
      byShop.get(shop.id) ?? [],
      Boolean(shop.whatsapp_phone_e164),
    );
    const cost = computeShopMessageCost(counts, rates);
    for (const key of cost.missingRates) missing.add(key);
    totals.inbound += counts.inbound;
    totals.freeformBuyer += counts.outboundFreeformBuyer;
    totals.freeformSeller += counts.outboundFreeformSeller;
    totals.templates += counts.deliveredTemplates;
    totals.failed += counts.failedOutbound;
    if (cost.totalGbp === "partial") totals.partial = true;
    else totals.knownTotal += cost.totalGbp;

    table.push([
      shop.name,
      shop.slug,
      String(counts.inbound),
      String(counts.outboundFreeformBuyer),
      String(counts.outboundFreeformSeller),
      String(counts.deliveredTemplates),
      String(counts.failedOutbound),
      money(cost.twilioGbp),
      money(cost.metaTemplatesGbp),
      money(cost.metaServiceGbp),
      money(cost.numberRentalGbp),
      money(cost.totalGbp),
    ]);
  }

  table.push([
    "TOTAL",
    "",
    String(totals.inbound),
    String(totals.freeformBuyer),
    String(totals.freeformSeller),
    String(totals.templates),
    String(totals.failed),
    "",
    "",
    "",
    "",
    totals.partial ? "partial" : totals.knownTotal.toFixed(4),
  ]);

  const widths = header.map((_, col) =>
    Math.max(...table.map((row) => row[col]?.length ?? 0)),
  );
  console.log(`WhatsApp message costs for ${month} (Europe/London)`);
  console.log(`Window: ${startIso} .. ${endIso}`);
  for (const row of table) {
    console.log(
      row.map((cell, col) => cell.padEnd(widths[col] ?? 0)).join("  "),
    );
  }

  const missingList = [...missing];
  if (missingList.length === 0) {
    console.log("All needed rates were set.");
  } else {
    console.log(`Rates not set: ${missingList.join(", ")}`);
  }

  const csvPath = argValue("csv");
  if (csvPath) {
    const abs = resolve(root, csvPath);
    mkdirSync(dirname(abs), { recursive: true });
    const csv = table
      .map((row) => row.map((cell) => csvEscape(cell)).join(","))
      .join("\n");
    writeFileSync(abs, `${csv}\n`, "utf8");
    console.log(`Wrote ${csvPath}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
