import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { InboxPreviewForm } from "./preview-form";

export default function InboxPreviewPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6 text-[var(--tf-text-primary)]">
      <div>
        <Link
          href="/dashboard/inbox"
          className="inline-flex items-center gap-1 text-sm text-[var(--tf-text-secondary)] hover:text-[var(--tf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-mint)]"
        >
          <ArrowLeft className="size-4" />
          Back to inbox
        </Link>
        <h1 className="tf-page-heading mt-3">
          Preview AI replies
        </h1>
        <p className="mt-1 rounded-lg border border-tradeflow-status-warning-border bg-tradeflow-status-warning px-3 py-2 text-sm text-tradeflow-status-warning-text">
          Sandbox only. This calls the real assistant against your live catalog
          and settings, but it does not send WhatsApp, create orders, or write
          to the messages table.
        </p>
      </div>
      <InboxPreviewForm />
    </div>
  );
}
