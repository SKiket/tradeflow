import { labelCopy, type LabelLang } from "@/lib/orders/label-copy";

export type ShippingParcel = {
  parcelIndex: number;
  carrier: string;
  trackingNumber: string;
  labelUrl: string | null;
  qrCodeUrl: string | null;
};

export function ShippingCard({
  lang,
  parcels,
}: {
  lang: LabelLang;
  parcels: ShippingParcel[];
}) {
  if (!parcels.length) return null;
  const copy = labelCopy(lang);
  return (
    <section
      className="space-y-3 rounded-xl border border-[var(--tf-border)] bg-[var(--tf-bg-surface)] p-4"
      data-tf-shipping-card
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--tf-text-secondary)]">
        {copy.shipping}
      </h2>
      {parcels.map((parcel) => (
        <p
          key={`${parcel.parcelIndex}-${parcel.trackingNumber}`}
          className="text-sm text-[var(--tf-text-primary)]"
        >
          {copy.parcelLine(
            parcel.parcelIndex + 1,
            parcels.length,
            parcel.carrier,
            parcel.trackingNumber,
          )}
          {parcel.labelUrl ? (
            <>
              {" · "}
              <a
                href={parcel.labelUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
              >
                {copy.labelPdf}
              </a>
            </>
          ) : null}
          {parcel.qrCodeUrl ? (
            <>
              {" · "}
              <a
                href={parcel.qrCodeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--copalla-teal)] underline-offset-4 hover:underline"
              >
                {copy.dropOffQr}
              </a>
            </>
          ) : null}
        </p>
      ))}
    </section>
  );
}
