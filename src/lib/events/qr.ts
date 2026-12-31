import QRCode from "qrcode";

import { QR_DARK, QR_LIGHT } from "@/lib/brand/constants";

/** Inline SVG of a ticket ref. The QR payload is only the ref, e.g. TK-1A2B3C4D. */
export async function ticketQrSvg(ticketRef: string): Promise<string> {
  return QRCode.toString(ticketRef, {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: QR_DARK, light: QR_LIGHT },
  });
}
