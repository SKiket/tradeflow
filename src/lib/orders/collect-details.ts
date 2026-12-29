import { t } from "@/lib/i18n";
import { collectByOrNull, formatCollectBy } from "@/lib/orders/collect-window";

export const COLLECT_DETAIL_MAX = 300;

export type CollectDetails = {
  address: string | null;
  hours: string | null;
  instructions: string | null;
};

export function normaliseCollectDetail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, COLLECT_DETAIL_MAX);
}

export function collectDetailsFromRow(row: {
  collect_address?: unknown;
  collect_hours?: unknown;
  collect_instructions?: unknown;
} | null): CollectDetails {
  return {
    address: normaliseCollectDetail(row?.collect_address),
    hours: normaliseCollectDetail(row?.collect_hours),
    instructions: normaliseCollectDetail(row?.collect_instructions),
  };
}

export function hasCollectDetails(details: CollectDetails): boolean {
  return Boolean(details.address || details.hours || details.instructions);
}

export function collectDetailsNeedPlaceNote(
  collectEnabled: boolean,
  details: CollectDetails,
): boolean {
  return collectEnabled && (!details.address || !details.hours);
}

/** Freeform ready message. Template body stays unchanged. */
export function collectReadyMessage(
  lang: string | null | undefined,
  orderRef: string,
  details: CollectDetails,
  collectBy?: string | null,
  flexible = false,
  url?: string,
): string {
  const lines = [
    t("collect.ready_intro", lang, { orderRef }),
  ];
  if (details.address) {
    lines.push(t("collect.from", lang, { address: details.address }));
  }
  if (details.hours) {
    lines.push(t("collect.hours", lang, { hours: details.hours }));
  }
  if (details.instructions) {
    lines.push(details.instructions);
  }
  const collectByIso = collectByOrNull(collectBy);
  if (collectByIso) {
    lines.push(
      t("collect.please_collect_by", lang, {
        date: formatCollectBy(collectByIso, lang),
      }),
    );
  }
  if (url) lines.push(t("dispatch.track_order", lang, { url }));
  lines.push(
    t(flexible ? "collect.reply_time_or_place" : "collect.reply_time", lang),
  );
  return lines.join("\n");
}

export function showCollectDetailsCard(params: {
  deliveryMethod: string | null | undefined;
  readyForCollectionAt: string | null | undefined;
  details: CollectDetails;
}): boolean {
  return (
    params.deliveryMethod === "collect" &&
    Boolean(params.readyForCollectionAt?.trim()) &&
    hasCollectDetails(params.details)
  );
}

export function sellerCollectToldLine(
  lang: string | null | undefined,
  details: CollectDetails,
): string {
  return t("collect.buyers_told", lang, {
    address: details.address ?? "—",
    hours: details.hours ?? "—",
  });
}
