"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";

import type { SellerAttentionItem } from "@/lib/dashboard/seller-attention";
import {
  attentionUiCopy,
  formatAttentionRow,
  type AttentionLang,
} from "@/lib/dashboard/seller-attention-copy";

const MAX_VISIBLE = 5;

const CTA_FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)] focus-visible:ring-offset-2";

export function SellerAttentionPanel({
  items,
  lang,
}: {
  items: SellerAttentionItem[];
  lang: AttentionLang;
}) {
  const [expanded, setExpanded] = useState(false);
  const copy = attentionUiCopy(lang);

  if (items.length === 0) {
    return (
      <section
        aria-label={copy.title}
        className="rounded-xl border border-tradeflow-status-success-border border-l-4 border-l-[var(--tf-status-success)] bg-tradeflow-status-success px-4 py-4 text-tradeflow-status-success-text"
        data-tf-attention="caught-up"
      >
        <p className="text-sm font-semibold">{copy.allCaughtUp}</p>
        <p className="mt-0.5 text-sm text-[var(--tf-text-secondary)]">
          {copy.allCaughtUpBody}
        </p>
      </section>
    );
  }

  const visible = expanded ? items : items.slice(0, MAX_VISIBLE);
  const hasMore = items.length > MAX_VISIBLE;

  return (
    <section
      aria-label={copy.title}
      className="rounded-xl border border-tradeflow-status-warning-border border-l-4 border-l-[var(--copalla-amber)] bg-tradeflow-status-warning px-3 py-3 text-tradeflow-status-warning-text sm:px-4"
      data-tf-attention="list"
      data-tf-attention-count={items.length}
    >
      <p className="px-1 text-sm font-semibold tracking-tight">{copy.title}</p>
      <ul className="mt-2 divide-y divide-[var(--tf-border)]">
        {visible.map((item) => {
          const row = formatAttentionRow(item, lang);
          return (
            <li key={item.kind}>
              <Link
                href={item.href}
                className={`flex items-center gap-3 rounded-lg px-1 py-3 transition-colors hover:bg-[var(--tf-bg-surface)] active:bg-[var(--tf-bg-surface)] ${CTA_FOCUS}`}
                data-tf-attention-kind={item.kind}
                data-tf-attention-row-count={item.count}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--copalla-navy)] text-xs font-bold text-[var(--copalla-white)]">
                  {item.count > 99 ? "99+" : item.count}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium leading-snug text-[var(--tf-text-primary)]">
                    {row.label}
                  </span>
                  <span className="mt-0.5 block text-xs leading-snug text-[var(--tf-text-secondary)]">
                    {row.reason}
                  </span>
                </span>
                <ChevronRight
                  className="size-4 shrink-0 text-[var(--tf-text-muted)]"
                  aria-hidden
                />
              </Link>
            </li>
          );
        })}
      </ul>
      {hasMore ? (
        <button
          type="button"
          className={`mt-1 w-full rounded-lg px-2 py-2 text-center text-sm font-medium text-[var(--copalla-navy)] underline-offset-2 hover:underline ${CTA_FOCUS}`}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? copy.showLess : copy.seeAll}
        </button>
      ) : null}
    </section>
  );
}
