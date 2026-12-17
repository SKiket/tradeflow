import { isAiPausedSkip } from "@/lib/inbox/ai-pause";

export type InboxThreadStatus = "needs_reply" | "order_placed" | "general";

export function threadStatusLabel(status: InboxThreadStatus): string {
  switch (status) {
    case "needs_reply":
      return "Needs seller reply";
    case "order_placed":
      return "Order placed";
    default:
      return "General";
  }
}

export function threadStatusClass(status: InboxThreadStatus): string {
  switch (status) {
    case "needs_reply":
      return "border border-tradeflow-status-warning-border bg-tradeflow-status-warning text-tradeflow-status-warning-text";
    case "order_placed":
      return "border border-tradeflow-status-success-border bg-tradeflow-status-success text-tradeflow-status-success-text";
    default:
      return "border border-tradeflow-status-neutral-border bg-tradeflow-status-neutral text-tradeflow-status-neutral-text";
  }
}

export function parseNeedsSellerReply(parse: unknown): boolean {
  if (!parse || typeof parse !== "object") return false;
  const row = parse as Record<string, unknown>;
  return row.needs_clarification === true || row.escalate_to_seller === true;
}

export function resolveThreadStatus(params: {
  lastInboundParse: unknown;
  lastDirection: string;
  hasPlacedOrder: boolean;
  aiPaused: boolean;
}): InboxThreadStatus {
  if (
    parseNeedsSellerReply(params.lastInboundParse) ||
    isAiPausedSkip(params.lastInboundParse)
  ) {
    return "needs_reply";
  }
  if (params.aiPaused && params.lastDirection === "inbound") {
    return "needs_reply";
  }
  if (params.hasPlacedOrder) return "order_placed";
  return "general";
}
