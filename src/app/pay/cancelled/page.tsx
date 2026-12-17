import type { Metadata } from "next";

import {
  PayResultShell,
  PayStatusIcon,
} from "@/components/brand/pay-result";

export const metadata: Metadata = {
  title: "Payment cancelled",
};

export default function PayCancelledPage() {
  return (
    <PayResultShell
      shop={{ name: "Jelillow", logoUrl: null, accentColor: null }}
    >
      <PayStatusIcon tone="neutral" />
      <h1 className="font-[family-name:var(--font-heading)] text-2xl font-bold tracking-[-0.3px]">
        Payment cancelled
      </h1>
      <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
        You closed the payment page without completing checkout.
      </p>
      <p className="mt-3 text-sm text-[var(--tf-text-secondary)]">
        Return to WhatsApp if you&apos;d like to try again.
      </p>
    </PayResultShell>
  );
}
