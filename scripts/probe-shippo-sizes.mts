/**
 * Read-only Shippo size probe. Creates TEST shipments only; never buys labels.
 * Uses the dispatch address from the environment when present, otherwise the
 * known London test dispatch address. Destination is a generic UK test address.
 *
 *   npx --yes tsx scripts/probe-shippo-sizes.mts
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { SIZE_CLASSES, type SizeClass } from "../src/lib/orders/delivery-rates.ts";
import { poundsToPence } from "../src/lib/shipping/courier-rule.ts";
import {
  PARCEL_MAX_GRAMS,
  SIZE_CLASS_CM,
} from "../src/lib/shipping/parcel-dimensions.ts";
import { createShipment } from "../src/lib/shippo/client.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEIGHTS = [500, 2000, 5000, 15000];

for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
  const l = line.trim();
  const eq = l.indexOf("=");
  if (!l || l.startsWith("#") || eq < 0) continue;
  process.env[l.slice(0, eq)] ??= l.slice(eq + 1).replace(/^(["'])(.*)\1$/, "$2");
}

if (!process.env.SHIPPO_API_KEY?.trim().startsWith("shippo_test_")) {
  console.error("Abort: SHIPPO_API_KEY must be a Shippo TEST key");
  process.exit(1);
}

function envOr(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value || fallback;
}

const addressFrom = {
  name: envOr("DISPATCH_NAME", "Jelillow test dispatch"),
  street1: envOr("DISPATCH_ADDRESS_LINE1", "27 Old Gloucester Street"),
  city: envOr("DISPATCH_CITY", "London"),
  zip: envOr("DISPATCH_POSTCODE", "WC1N 3AX"),
  country: "GB",
};

const addressTo = {
  name: "UK Test Recipient",
  street1: "10 Downing Street",
  city: "London",
  zip: "SW1A 2AA",
  country: "GB",
};

function cheapestByCarrier(
  rates: Array<{ provider?: string; amount?: string }>,
): string {
  const best = new Map<string, number>();
  for (const rate of rates) {
    const carrier = rate.provider?.trim() || "unknown";
    const pence = poundsToPence(rate.amount ?? "");
    if (pence == null) continue;
    const current = best.get(carrier);
    if (current == null || pence < current) best.set(carrier, pence);
  }
  return [...best.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([carrier, pence]) => `${carrier} ${pence}p`)
    .join("; ");
}

function firstMessage(shipment: {
  messages?: Array<{ text?: string }>;
  rates?: Array<{ messages?: Array<{ text?: string }> }>;
}): string {
  for (const message of shipment.messages ?? []) {
    if (message.text?.trim()) return message.text.trim();
  }
  for (const rate of shipment.rates ?? []) {
    for (const message of rate.messages ?? []) {
      if (message.text?.trim()) return message.text.trim();
    }
  }
  return "";
}

async function main() {
  console.log("size\tweight_g\trates\tcarriers\tmessage");
  for (const size of SIZE_CLASSES) {
    for (const weight of WEIGHTS) {
      if (weight > PARCEL_MAX_GRAMS[size as SizeClass]) continue;
      const shipment = await createShipment({
        addressFrom,
        addressTo,
        weightGrams: weight,
        dimensions: SIZE_CLASS_CM[size as SizeClass],
        metadata: `probe-size-${size}-${weight}`,
      });
      const rates = shipment.rates ?? [];
      const carriers = rates.length ? cheapestByCarrier(rates) : "";
      const message = rates.length ? "" : firstMessage(shipment);
      console.log(
        `${size}\t${weight}\t${rates.length}\t${carriers}\t${message}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
