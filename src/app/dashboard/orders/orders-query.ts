import { SELLER_STATUSES } from "@/lib/orders/display";

export const ORDERS_PAGE_SIZE = 25;

export const TO_PACK_FILTER = "TO_PACK";

export function parseOrdersStatus(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || trimmed.toUpperCase() === "ALL") return "ALL";
  const upper = trimmed.toUpperCase().replace(/-/g, "_");
  if (upper === TO_PACK_FILTER) return TO_PACK_FILTER;
  return (SELLER_STATUSES as readonly string[]).includes(upper) ? upper : "ALL";
}

export function parseOrdersPage(raw: string | null | undefined): number {
  const n = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

export function buildOrdersHref(opts: {
  pathname: string;
  status: string;
  page: number;
  q: string;
}): string {
  const params = new URLSearchParams();
  if (opts.status !== "ALL") {
    params.set(
      "status",
      opts.status === "TO_PACK" ? "to_pack" : opts.status.toLowerCase(),
    );
  }
  if (opts.page > 1) params.set("page", String(opts.page));
  const q = opts.q.trim();
  if (q) params.set("q", q);
  const qs = params.toString();
  return qs ? `${opts.pathname}?${qs}` : opts.pathname;
}
