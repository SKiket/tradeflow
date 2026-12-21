/**
 * Monthly WhatsApp usage and estimated cost for one shop.
 *
 * Assumption: `isInServiceWindow` allows freeform only within 24 hours of the
 * customer's last inbound message. Outside that window the send path uses a
 * pre-approved template. This report therefore treats send_mode=template as a
 * utility template sent outside the customer-service window.
 *
 * Counts include messages whatever deleted_at says: they were sent and billed.
 *
 * Our delivery_status values are sent | failed | simulated | superseded |
 * expired | failed_processing. Meta charges delivered messages; this report
 * treats delivery_status=sent (or a legacy null outbound status) as delivered.
 * Failed, simulated, superseded, expired, and failed_processing outbound rows
 * are shown separately and are not charged by Meta or Twilio.
 */

import type { MessagingRates } from "@/lib/costs/messaging-rates";

export const LONDON_TZ = "Europe/London";

export const FAILED_OUTBOUND_STATUSES = [
  "failed",
  "simulated",
  "superseded",
  "expired",
  "failed_processing",
] as const;

export type MessageCostRow = {
  business_id: string;
  direction: string | null;
  send_mode: string | null;
  template_key: string | null;
  delivery_status: string | null;
  delivery_audience: string | null;
  created_at: string;
};

export type AudienceSplit = {
  buyer: number;
  seller: number;
};

export type ShopMessageCounts = {
  inbound: number;
  outboundFreeformBuyer: number;
  outboundFreeformSeller: number;
  outboundTemplateBuyer: number;
  outboundTemplateSeller: number;
  templatesByKey: Record<string, AudienceSplit>;
  failedOutbound: number;
  nonFailedOutbound: number;
  deliveredFreeform: number;
  deliveredTemplates: number;
  hasWhatsappNumber: boolean;
};

export type CostLine = number | "rate not set";

export type ShopMessageCost = {
  counts: ShopMessageCounts;
  twilioGbp: CostLine;
  metaTemplatesGbp: CostLine;
  metaServiceGbp: CostLine;
  numberRentalGbp: CostLine;
  totalGbp: number | "partial";
  missingRates: string[];
};

const FAILED_SET = new Set<string>(FAILED_OUTBOUND_STATUSES);

export function emptyShopMessageCounts(
  hasWhatsappNumber = false,
): ShopMessageCounts {
  return {
    inbound: 0,
    outboundFreeformBuyer: 0,
    outboundFreeformSeller: 0,
    outboundTemplateBuyer: 0,
    outboundTemplateSeller: 0,
    templatesByKey: {},
    failedOutbound: 0,
    nonFailedOutbound: 0,
    deliveredFreeform: 0,
    deliveredTemplates: 0,
    hasWhatsappNumber,
  };
}

export function isFailedOutbound(status: string | null | undefined): boolean {
  return Boolean(status && FAILED_SET.has(status));
}

function audienceOf(value: string | null | undefined): "buyer" | "seller" {
  return value === "seller" ? "seller" : "buyer";
}

function addTemplate(
  counts: ShopMessageCounts,
  key: string,
  audience: "buyer" | "seller",
) {
  const current = counts.templatesByKey[key] ?? { buyer: 0, seller: 0 };
  current[audience] += 1;
  counts.templatesByKey[key] = current;
  if (audience === "seller") counts.outboundTemplateSeller += 1;
  else counts.outboundTemplateBuyer += 1;
}

export function countShopMessages(
  rows: MessageCostRow[],
  hasWhatsappNumber: boolean,
): ShopMessageCounts {
  const counts = emptyShopMessageCounts(hasWhatsappNumber);
  for (const row of rows) {
    if (row.direction === "inbound") {
      counts.inbound += 1;
      continue;
    }
    if (row.direction !== "outbound") continue;
    if (isFailedOutbound(row.delivery_status)) {
      counts.failedOutbound += 1;
      continue;
    }
    counts.nonFailedOutbound += 1;
    const audience = audienceOf(row.delivery_audience);
    if (row.send_mode === "template") {
      counts.deliveredTemplates += 1;
      addTemplate(counts, row.template_key?.trim() || "(unknown)", audience);
      continue;
    }
    counts.deliveredFreeform += 1;
    if (audience === "seller") counts.outboundFreeformSeller += 1;
    else counts.outboundFreeformBuyer += 1;
  }
  return counts;
}

function lineCost(quantity: number, rate: number | null): CostLine {
  if (quantity === 0) return 0;
  if (rate == null) return "rate not set";
  return quantity * rate;
}

export function computeShopMessageCost(
  counts: ShopMessageCounts,
  rates: MessagingRates,
): ShopMessageCost {
  const missingRates: string[] = [];
  const twilioQty = counts.inbound + counts.nonFailedOutbound;
  const twilioGbp = lineCost(twilioQty, rates.twilioFeePerMessageGbp);
  if (twilioGbp === "rate not set") missingRates.push("twilioFeePerMessageGbp");

  const metaTemplatesGbp = lineCost(
    counts.deliveredTemplates,
    rates.metaUtilityTemplateRateGbp,
  );
  if (metaTemplatesGbp === "rate not set") {
    missingRates.push("metaUtilityTemplateRateGbp");
  }

  const chargedService = Math.max(
    0,
    counts.deliveredFreeform - rates.metaFreeServiceMessagesPerNumberPerMonth,
  );
  const metaServiceGbp = lineCost(chargedService, rates.metaServiceRateGbp);
  if (metaServiceGbp === "rate not set") missingRates.push("metaServiceRateGbp");

  const rentalQty = counts.hasWhatsappNumber ? 1 : 0;
  const numberRentalGbp = lineCost(rentalQty, rates.numberRentalPerMonthGbp);
  if (numberRentalGbp === "rate not set") {
    missingRates.push("numberRentalPerMonthGbp");
  }

  const lines = [twilioGbp, metaTemplatesGbp, metaServiceGbp, numberRentalGbp];
  const known = lines.filter((line): line is number => typeof line === "number");
  const totalGbp =
    missingRates.length > 0
      ? "partial"
      : known.reduce((sum, value) => sum + value, 0);

  return {
    counts,
    twilioGbp,
    metaTemplatesGbp,
    metaServiceGbp,
    numberRentalGbp,
    totalGbp,
    missingRates,
  };
}

function londonParts(at: Date): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

export function londonYearMonth(at: Date = new Date()): string {
  const parts = londonParts(at);
  return `${parts.year}-${parts.month}`;
}

export function parseReportMonth(
  raw: string | undefined,
  now: Date = new Date(),
): string {
  if (!raw) return londonYearMonth(now);
  if (!/^\d{4}-\d{2}$/.test(raw)) {
    throw new Error(`Invalid --month=${raw}. Use YYYY-MM.`);
  }
  const month = Number.parseInt(raw.slice(5, 7), 10);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid --month=${raw}. Use YYYY-MM.`);
  }
  return raw;
}

function londonLocalToUtc(ymd: string, hms: string): Date {
  let utc = Date.parse(`${ymd}T${hms}Z`);
  for (let i = 0; i < 4; i += 1) {
    const shown = londonParts(new Date(utc));
    const shownAsUtc = Date.parse(
      `${shown.year}-${shown.month}-${shown.day}T${shown.hour}:${shown.minute}:${shown.second}Z`,
    );
    const wantedAsUtc = Date.parse(`${ymd}T${hms}Z`);
    const delta = wantedAsUtc - shownAsUtc;
    if (delta === 0) break;
    utc += delta;
  }
  return new Date(utc);
}

export function londonMonthBounds(month: string): {
  startIso: string;
  endIso: string;
} {
  const parsed = parseReportMonth(month);
  const [yearText, monthText] = parsed.split("-");
  const year = Number.parseInt(yearText!, 10);
  const monthNum = Number.parseInt(monthText!, 10);
  const nextYear = monthNum === 12 ? year + 1 : year;
  const nextMonth = monthNum === 12 ? 1 : monthNum + 1;
  const start = londonLocalToUtc(`${parsed}-01`, "00:00:00");
  const end = londonLocalToUtc(
    `${nextYear}-${String(nextMonth).padStart(2, "0")}-01`,
    "00:00:00",
  );
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

export function isInLondonMonth(createdAt: string, month: string): boolean {
  const t = Date.parse(createdAt);
  if (Number.isNaN(t)) return false;
  const { startIso, endIso } = londonMonthBounds(month);
  return t >= Date.parse(startIso) && t < Date.parse(endIso);
}
