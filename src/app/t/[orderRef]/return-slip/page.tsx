import type { Metadata } from "next";
import { connection } from "next/server";
import { notFound } from "next/navigation";

import { ORDER_STATUS } from "@/lib/orders/status";
import { resolveOgImageUrl, shareMetadata } from "@/lib/seo/open-graph";
import { returnSlipUrl, trackingUrl } from "@/lib/storefront/url";
import {
  fetchPublicReturnSlip,
  type PublicReturnSlip,
} from "@/lib/tracking/public-order";
import { hasTrackingAccess, trackingTokenParam } from "@/lib/tracking/token";

import { PrintSlipButton } from "./print-button";

export const dynamic = "force-dynamic";

interface ReturnSlipPageProps {
  params: Promise<{ orderRef: string }>;
  searchParams: Promise<{ k?: string | string[] }>;
}

async function loadAuthorizedSlip({
  params,
  searchParams,
}: ReturnSlipPageProps) {
  const [{ orderRef }, query] = await Promise.all([params, searchParams]);
  const trackingToken = trackingTokenParam(query.k);
  const slip = (await hasTrackingAccess(orderRef, trackingToken))
    ? await fetchPublicReturnSlip(orderRef)
    : null;
  return { slip, trackingToken };
}

const SLIP_STATUSES = new Set<string>([
  ORDER_STATUS.RETURN_APPROVED,
  ORDER_STATUS.RETURNED,
]);

export async function generateMetadata(
  props: ReturnSlipPageProps,
): Promise<Metadata> {
  const { slip, trackingToken } = await loadAuthorizedSlip(props);
  if (!slip || !SLIP_STATUSES.has(slip.status)) {
    return { title: "Return slip not found" };
  }
  return shareMetadata({
    title: `Return slip ${slip.orderRef}`,
    description: `Return slip for ${slip.orderRef}`,
    url: returnSlipUrl(slip.orderRef, trackingToken),
    imageUrl: resolveOgImageUrl(null, null),
    imageAlt: "Jelillow",
  });
}

export default async function ReturnSlipPage(props: ReturnSlipPageProps) {
  await connection();
  const { slip, trackingToken } = await loadAuthorizedSlip(props);
  if (!slip || !SLIP_STATUSES.has(slip.status)) notFound();

  return <ReturnSlipView slip={slip} trackingToken={trackingToken} />;
}

function ReturnSlipView({
  slip,
  trackingToken,
}: {
  slip: PublicReturnSlip;
  trackingToken: string;
}) {
  const addressLines = [
    slip.returnAddress.line1,
    slip.returnAddress.city,
    slip.returnAddress.postcode,
  ].filter((line): line is string => Boolean(line));

  return (
    <>
      <style>{`
        @media print {
          @page { margin: 16mm; }
          html, body { background: white !important; color: black !important; }
          .return-slip-no-print { display: none !important; }
          .return-slip-sheet {
            box-shadow: none !important;
            border: 1px solid black !important;
          }
        }
      `}</style>
      <div className="mx-auto min-h-full max-w-lg bg-[var(--tf-bg-page)] px-4 py-8 text-[var(--tf-text-primary)]">
        <div className="return-slip-no-print mb-6 flex items-center justify-between gap-3">
          <a
            href={trackingUrl(slip.orderRef, trackingToken)}
            className="text-sm text-[var(--tf-text-primary)] underline underline-offset-4"
          >
            Back to order
          </a>
          <PrintSlipButton />
        </div>

        <article className="return-slip-sheet rounded-2xl border border-[var(--tf-border)] border-t-4 border-t-[var(--tenant-accent)] bg-[var(--tf-bg-surface)] p-6">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
            Return slip
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">
            {slip.orderRef}
          </h1>
          <p className="mt-1 text-sm text-[var(--tf-text-secondary)]">
            Enclose this slip with your parcel. You arrange and pay return
            postage.
          </p>

          <section className="mt-6 border-t border-[var(--tf-border)] pt-4">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
              Return to
            </h2>
            <address className="mt-2 not-italic leading-6">
              <p className="font-semibold">{slip.businessName}</p>
              {addressLines.length === 0 ? (
                <p>Address not on file — contact the seller.</p>
              ) : (
                addressLines.map((line) => <p key={line}>{line}</p>)
              )}
            </address>
          </section>

          {slip.items.length > 0 ? (
            <section className="mt-6 border-t border-[var(--tf-border)] pt-4">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
                Items
              </h2>
              <ul className="mt-2 space-y-1 text-sm">
                {slip.items.map((item, index) => (
                  <li key={`${item.productName}-${index}`}>
                    {item.productName}
                    {item.variantLabel ? ` (${item.variantLabel})` : ""} ×
                    {item.quantity}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </article>
      </div>
    </>
  );
}
