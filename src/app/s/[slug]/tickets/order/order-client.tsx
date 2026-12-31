"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ticketBuyerCopy } from "@/lib/events/buyer-copy";
import type { PublicTicketOrder } from "@/lib/events/buyer-pages";
import { formatGbpPence } from "@/lib/money/gbp";

export function OrderClient({
  slug,
  orderRef,
  token,
  order,
}: {
  slug: string;
  orderRef: string;
  token: string;
  order: PublicTicketOrder;
}) {
  const copy = ticketBuyerCopy(order.lang);
  const router = useRouter();
  const [openId, setOpenId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [lang, setLang] = useState<"en" | "fr">(order.lang);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(path: string, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      refundPence?: number;
    };
    setBusy(false);
    if (!response.ok || !json.ok) {
      setError(json.error || copy.loadError);
      return null;
    }
    return json;
  }

  return (
    <div className="space-y-4">
      {notice ? <p className="text-sm">{notice}</p> : null}
      {error ? <p className="text-sm text-[var(--tf-status-danger-text)]">{error}</p> : null}
      {order.tickets.map((ticket) => (
        <div
          key={ticket.id}
          className="space-y-3 rounded-[16px] border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] px-4 py-4"
        >
          <p className="font-medium">{ticket.typeName}</p>
          <p className="text-sm text-[var(--tf-text-secondary)]">
            {ticket.holderName} · {ticket.ref} · {statusLabel(ticket.status, copy)}
          </p>
          <p className="font-sans text-sm tabular-nums">
            {ticket.pricePence <= 0 ? copy.free : formatGbpPence(ticket.pricePence, order.lang)}
          </p>
          {ticket.refundUntil ? (
            <p className="text-sm">{copy.refundUntil(ticket.refundUntil)}</p>
          ) : null}
          {ticket.refundClosed ? (
            <p className="text-sm">{copy.refundClosed(order.shopName)}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Link
              href={ticket.accessPath}
              className="inline-flex min-h-11 items-center rounded-full border border-[var(--copalla-navy)] px-4 text-sm font-medium"
            >
              {copy.viewTicket}
            </Link>
            {ticket.canTransfer ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setOpenId(ticket.id)}
              >
                {copy.transfer}
              </Button>
            ) : null}
            {ticket.canRefund ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={busy}
                onClick={() =>
                  void post(`/api/s/${encodeURIComponent(slug)}/tickets/refund`, {
                    ref: orderRef,
                    t: token,
                    ticketId: ticket.id,
                  }).then((json) => {
                    if (json) {
                      setNotice(
                        `${copy.refunded} ${formatGbpPence(json.refundPence ?? ticket.pricePence, order.lang)}`,
                      );
                      router.refresh();
                    }
                  })
                }
              >
                {copy.refund}
              </Button>
            ) : null}
            {ticket.canCancel ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={busy}
                onClick={() =>
                  void post(`/api/s/${encodeURIComponent(slug)}/tickets/refund`, {
                    ref: orderRef,
                    t: token,
                    ticketId: ticket.id,
                  }).then((json) => {
                    if (json) {
                      setNotice(copy.cancelled);
                      router.refresh();
                    }
                  })
                }
              >
                {copy.cancelTicket}
              </Button>
            ) : null}
          </div>
          {openId === ticket.id ? (
            <div className="space-y-2">
              <Input
                className="min-h-11"
                placeholder={copy.newHolder}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Input
                className="min-h-11"
                placeholder={copy.phone}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
              <select
                className="min-h-11 w-full rounded-md border border-[var(--tf-border)] px-3"
                value={lang}
                onChange={(e) => setLang(e.target.value === "fr" ? "fr" : "en")}
              >
                <option value="en">English</option>
                <option value="fr">Français</option>
              </select>
              <Button
                type="button"
                className="min-h-11"
                disabled={busy}
                onClick={() =>
                  void post(`/api/s/${encodeURIComponent(slug)}/tickets/transfer`, {
                    orderRef,
                    t: token,
                    ticketId: ticket.id,
                    name,
                    phone,
                    lang,
                  }).then((json) => {
                    if (json) {
                      setNotice(copy.transferDone);
                      setOpenId(null);
                      router.refresh();
                    }
                  })
                }
              >
                {copy.confirmTransfer}
              </Button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function statusLabel(
  status: string,
  copy: ReturnType<typeof ticketBuyerCopy>,
): string {
  if (status === "checked_in") return copy.checkedIn;
  if (status === "refunded") return copy.refunded;
  if (status === "cancelled") return copy.cancelled;
  if (status === "held") return copy.held;
  return copy.valid;
}
