import QRCode from "qrcode";

import { QR_DARK, QR_LIGHT } from "@/lib/brand/constants";
import { ticketQrPayload } from "@/lib/events/tokens";

/** Inline SVG of "<TK-ref>.<code>". The printed ref on the ticket stays the plain TK-ref. */
export async function ticketQrSvg(
  ticketRef: string,
  accessTokenVersion: number,
): Promise<string> {
  return QRCode.toString(ticketQrPayload(ticketRef, accessTokenVersion), {
    type: "svg",
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: QR_DARK, light: QR_LIGHT },
  });
}
