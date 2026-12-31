import type Stripe from "stripe";

import { getStripe } from "@/lib/stripe/client";
import { resolveLang } from "@/lib/i18n";

function getAppBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return "http://localhost:3000";
}

/**
 * Hosted Checkout for a booking payment (destination charge).
 * Same pattern as createOrderCheckoutSession: fixed transfer_data.amount,
 * no application_fee_amount. Metadata uses booking_id / booking_ref, never order_id.
 */
export async function createBookingCheckoutSession(params: {
  connectedAccountId: string;
  bookingId: string;
  bookingRef: string;
  slug: string;
  serviceName: string;
  amountPence: number;
  sellerTransferPence: number;
  expiresAtUnix: number;
  lang?: string | null;
  cancelUrl?: string | null;
}): Promise<Stripe.Checkout.Session> {
  const base = getAppBaseUrl();
  const stripe = getStripe();
  const lang = resolveLang(params.lang);
  const transferAmount = Math.max(0, Math.trunc(params.sellerTransferPence));

  return stripe.checkout.sessions.create({
    mode: "payment",
    locale: lang === "fr" ? "fr" : "en",
    payment_method_types: ["card"],
    line_items: [
      {
        price_data: {
          currency: "gbp",
          unit_amount: params.amountPence,
          product_data: { name: params.serviceName },
        },
        quantity: 1,
      },
    ],
    payment_intent_data: {
      transfer_data: {
        destination: params.connectedAccountId,
        amount: transferAmount,
      },
      metadata: {
        booking_id: params.bookingId,
        booking_ref: params.bookingRef,
        seller_transfer_pence: String(transferAmount),
      },
    },
    metadata: {
      booking_id: params.bookingId,
      booking_ref: params.bookingRef,
    },
    success_url: `${base}/s/${params.slug}/book/confirmed?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url:
      params.cancelUrl?.trim() || `${base}/s/${params.slug}/book?cancelled=1`,
    expires_at: params.expiresAtUnix,
  });
}
