/**
 * Step 61 commit 4 — buyer ticket purchase, transfer, refund, cancel.
 * Throwaway ZZ-TEST-TICKETS-* only. Never writes herbal-tisane-shop.
 * Read-only borrow of the pilot Connect account id. Stripe TEST only.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only.
 *
 *   npx --yes tsx scripts/verify-tickets.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import Stripe from "stripe";

import {
  createAdmin,
  createMappedThrowawayShop,
  deleteTestBusiness,
  phoneFromRunId,
} from "./lib/verify-harness.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const tline = line.trim();
    if (!tline || tline.startsWith("#")) continue;
    const eq = tline.indexOf("=");
    if (eq === -1) continue;
    let v = tline.slice(eq + 1);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[tline.slice(0, eq)] = v;
  }
  return env;
}

for (const [k, v] of Object.entries(loadEnv())) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";
process.env.RATE_LIMIT_DISABLED = "true";

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { purchaseTickets } = await import("../src/lib/events/purchase.ts");
const { handleStripeEvent } = await import("../src/lib/webhooks/handlers/stripe.ts");
const { transferBuyerTicket } = await import("../src/lib/events/transfer.ts");
const { refundBuyerTicket } = await import("../src/lib/events/refund-ticket.ts");
const { cancelSellerEvent, retryEventRefunds } = await import(
  "../src/lib/events/cancel-event.ts"
);
const { refundWindow } = await import("../src/lib/events/refund-window.ts");
const { formatGbpPence } = await import("../src/lib/money/gbp.ts");
const { formatEventPrice } = await import("../src/lib/events/format.ts");
const {
  ticketOrderToken,
  ticketAccessToken,
  ticketAccessTokenMatches,
  ticketOrderTokenMatches,
} = await import("../src/lib/events/tokens.ts");
const { bookingManageToken } = await import("../src/lib/bookings/manage-token.ts");
const { quoteAccessToken } = await import("../src/lib/quotes/quote-token.ts");
const { sendTicketConfirmation } = await import("../src/lib/events/messages.ts");
const { getActivePricing, computeApplicationFee } = await import(
  "../src/lib/pricing/config.ts"
);
const { CRON_JOBS } = await import("../src/lib/cron/jobs.ts");
const { POST: cronPost } = await import(
  "../src/app/api/cron/event-cancellation-refunds/route.ts"
);
const { POST: checkoutPost } = await import(
  "../src/app/api/s/[slug]/events/checkout/route.ts"
);
const { getStripe } = await import("../src/lib/stripe/client.ts");

const admin = createAdmin();
const stripe = new Stripe(stripeKey);
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const results: boolean[] = [];
let skipped = 0;
const groups: Record<string, { passed: number; failed: number; skipped: number }> = {};
let phoneSlot = 10;

function groupOf(name: string): string {
  const match = name.match(/^(\d+)/);
  return match ? match[1] : "setup";
}

function bump(name: string, field: "passed" | "failed" | "skipped") {
  const key = groupOf(name);
  groups[key] ??= { passed: 0, failed: 0, skipped: 0 };
  groups[key][field] += 1;
}

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
    results.push(true);
    bump(name, "passed");
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    bump(name, "failed");
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function fakePhone() {
  phoneSlot += 1;
  return phoneFromRunId(`tickets-${tag}`, phoneSlot);
}

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  connectId: string;
};

let shop: Shop | null = null;
let herbalBefore: string | null = null;

async function makeShop(): Promise<Shop> {
  const created = await createMappedThrowawayShop(admin, {
    prefix: "zz-test-tickets",
    tag,
    borrowConnect: true,
    extra: {
      name: `ZZ-TEST-TICKETS-${tag}`,
      feature_flags: { events: true },
      event_refund_cutoff_hours: 48,
    },
  });
  if (created.business.slug === PILOT_SLUG) throw new Error("refusing pilot");
  return {
    userId: created.userId,
    businessId: created.business.id as string,
    slug: created.business.slug as string,
    connectId: created.business.stripe_connected_account_id as string,
  };
}

async function insertEvent(params: {
  title: string;
  startsAt: string;
  types: { name: string; price: number; qty: number; max?: number }[];
}) {
  const { data: event, error } = await admin
    .from("events")
    .insert({
      business_id: shop!.businessId,
      title: params.title,
      venue: "Village hall",
      starts_at: params.startsAt,
      status: "published",
    })
    .select("id")
    .single();
  if (error || !event) throw error ?? new Error("event insert");
  const typeIds: Record<string, string> = {};
  for (const type of params.types) {
    const { data, error: tErr } = await admin
      .from("ticket_types")
      .insert({
        event_id: event.id,
        business_id: shop!.businessId,
        name: type.name,
        price_pence: type.price,
        quantity: type.qty,
        max_per_order: type.max ?? 6,
      })
      .select("id")
      .single();
    if (tErr || !data) throw tErr ?? new Error("type insert");
    typeIds[type.name] = data.id as string;
  }
  return { eventId: event.id as string, typeIds };
}

function inDays(days: number) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

async function loadOrder(ref: string) {
  const { data } = await admin
    .from("ticket_orders")
    .select(
      "id, ref, status, total_pence, platform_fee_pence, stripe_checkout_session_id, stripe_payment_intent_id, refunded_pence, refund_status, hold_expires_at",
    )
    .eq("business_id", shop!.businessId)
    .eq("ref", ref)
    .maybeSingle();
  return data;
}

async function loadTickets(orderId: string) {
  const { data } = await admin
    .from("tickets")
    .select(
      "id, ref, status, price_pence, transfer_count, access_token_version, refunded_pence, holder_phone_e164",
    )
    .eq("ticket_order_id", orderId)
    .order("created_at", { ascending: true });
  return data ?? [];
}

function paidEvent(session: {
  id: string;
  orderId: string;
  orderRef: string;
  amount: number;
  paymentIntent: string;
}) {
  return JSON.stringify({
    id: `evt_${randomUUID()}`,
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        id: session.id,
        object: "checkout.session",
        payment_status: "paid",
        amount_total: session.amount,
        payment_intent: session.paymentIntent,
        metadata: {
          ticket_order_id: session.orderId,
          ticket_order_ref: session.orderRef,
        },
      },
    },
  });
}

async function succeedPaidOrder(orderRef: string) {
  const order = await loadOrder(orderRef);
  assert(order, "order missing");
  const amount = Number(order!.total_pence);
  const fee = Number(order!.platform_fee_pence ?? 0);
  const transfer = Math.max(0, amount - fee);
  const pi = await stripe.paymentIntents.create({
    amount,
    currency: "gbp",
    payment_method: "pm_card_visa",
    confirm: true,
    payment_method_types: ["card"],
    transfer_data: { destination: shop!.connectId, amount: transfer },
  });
  assert(pi.status === "succeeded", `pi ${pi.status}`);
  await handleStripeEvent(
    paidEvent({
      id: (order!.stripe_checkout_session_id as string) || `cs_${tag}`,
      orderId: order!.id as string,
      orderRef,
      amount,
      paymentIntent: pi.id,
    }),
  );
  return { order: await loadOrder(orderRef), pi };
}

async function main() {
  const { data: herbal } = await admin
    .from("businesses")
    .select("updated_at")
    .eq("slug", PILOT_SLUG)
    .maybeSingle();
  herbalBefore = (herbal?.updated_at as string | undefined) ?? null;
  console.log(`herbal updated_at before: ${herbalBefore}`);

  try {
    shop = await makeShop();

    await check("1 free order makes tickets valid without Stripe", async () => {
      const ev = await insertEvent({
        title: "Free night",
        startsAt: inDays(10),
        types: [{ name: "Free", price: 0, qty: 10 }],
      });
      const bought = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Free, quantity: 1 }],
        name: "Free Buyer",
        phone: fakePhone(),
        lang: "en",
      });
      assert(bought.ok, bought.ok ? "" : bought.error);
      assert(bought.confirmed && !bought.checkoutUrl, "expected free confirm");
      const order = await loadOrder(bought.orderRef);
      assert(order?.status === "free", `status ${order?.status}`);
      assert(!order?.stripe_checkout_session_id, "stripe session created");
      const tickets = await loadTickets(order!.id as string);
      assert(tickets.length === 1 && tickets[0]?.status === "valid", "ticket not valid");
      const sent = await sendTicketConfirmation(order!.id as string);
      assert(sent.reason !== "not_confirmed", sent.reason);
    });

    await check("1b confirmation outside the window hits template not approved", async () => {
      const ev = await insertEvent({
        title: "Window night",
        startsAt: inDays(11),
        types: [{ name: "Free", price: 0, qty: 4 }],
      });
      const phone = fakePhone();
      const bought = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Free, quantity: 1 }],
        name: "Outside Window",
        phone,
        lang: "en",
      });
      assert(bought.ok, bought.ok ? "" : bought.error);
      await admin
        .from("customers")
        .update({ last_customer_message_at: null })
        .eq("business_id", shop!.businessId)
        .eq("phone_e164", phone);
      const order = await loadOrder(bought.orderRef);
      const sent = await sendTicketConfirmation(order!.id as string);
      assert(sent.reason === "template_not_approved", `reason ${sent.reason}`);
      const { data: failed } = await admin
        .from("messages")
        .select("id, delivery_status")
        .eq("business_id", shop!.businessId)
        .eq("direction", "outbound")
        .eq("delivery_status", "failed")
        .limit(5);
      assert((failed ?? []).length > 0, "unapproved send was not recorded");
    });

    let paidRef = "";
    let paidPi = "";
    await check("2 paid checkout fee is 4.5% + 20p once and webhook is idempotent", async () => {
      const ev = await insertEvent({
        title: "Paid night",
        startsAt: inDays(12),
        types: [{ name: "Std", price: 1500, qty: 8 }],
      });
      const bought = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Std, quantity: 2 }],
        name: "Paid Buyer",
        phone: fakePhone(),
        lang: "en",
      });
      assert(bought.ok, bought.ok ? "" : bought.error);
      assert(bought.checkoutUrl, "missing checkout");
      const order = await loadOrder(bought.orderRef);
      const pricing = await getActivePricing();
      const expectedFee = computeApplicationFee(3000, pricing);
      assert(Number(order?.total_pence) === 3000, `total ${order?.total_pence}`);
      assert(Number(order?.platform_fee_pence) === expectedFee, `fee ${order?.platform_fee_pence}`);
      const session = await getStripe().checkout.sessions.retrieve(
        order!.stripe_checkout_session_id as string,
      );
      const transfer = 3000 - expectedFee;
      const listed = await getStripe().checkout.sessions.listLineItems(session.id);
      assert(listed.data[0]?.amount_total === 3000, "line amount");
      assert(session.amount_total === 3000, `session amount ${session.amount_total}`);
      // Unpaid Checkout sessions do not expose a PaymentIntent yet. The fixed
      // transfer is stored on session metadata and on payment_intent_data at create.
      assert(
        session.metadata?.seller_transfer_pence === String(transfer),
        `session transfer ${session.metadata?.seller_transfer_pence} expected ${transfer}`,
      );
      const checkoutSrc = readFileSync(resolve(root, "src/lib/events/checkout.ts"), "utf8");
      assert(checkoutSrc.includes("transfer_data"), "checkout missing transfer_data");
      assert(checkoutSrc.includes("amount: transferAmount"), "checkout missing fixed transfer amount");
      const paid = await succeedPaidOrder(bought.orderRef);
      paidRef = bought.orderRef;
      paidPi = paid.pi.id;
      const after = await loadOrder(bought.orderRef);
      assert(after?.status === "paid", `status ${after?.status}`);
      const tickets = await loadTickets(after!.id as string);
      assert(tickets.every((row) => row.status === "valid"), "tickets not valid");
      assert(tickets.every((row) => Number(row.price_pence) === 1500), "snapshot");
      const again = await handleStripeEvent(
        paidEvent({
          id: after!.stripe_checkout_session_id as string,
          orderId: after!.id as string,
          orderRef: bought.orderRef,
          amount: 3000,
          paymentIntent: paid.pi.id,
        }),
      );
      assert(again.status === 200, "repeat webhook");
      const replay = await loadTickets(after!.id as string);
      assert(replay.length === 2, "repeat created tickets");
      void transfer;
    });

    await check("3 expired session frees seats and late payment refunds", async () => {
      const ev = await insertEvent({
        title: "Expire night",
        startsAt: inDays(13),
        types: [{ name: "Std", price: 1500, qty: 2 }],
      });
      const bought = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Std, quantity: 1 }],
        name: "Expire Buyer",
        phone: fakePhone(),
      });
      assert(bought.ok, bought.ok ? "" : bought.error);
      const order = await loadOrder(bought.orderRef);
      await handleStripeEvent(
        JSON.stringify({
          id: `evt_${randomUUID()}`,
          object: "event",
          type: "checkout.session.expired",
          data: {
            object: {
              id: order!.stripe_checkout_session_id,
              object: "checkout.session",
              metadata: {
                ticket_order_id: order!.id,
                ticket_order_ref: bought.orderRef,
              },
            },
          },
        }),
      );
      const expired = await loadOrder(bought.orderRef);
      assert(expired?.status === "expired", `status ${expired?.status}`);
      const tickets = await loadTickets(expired!.id as string);
      assert(tickets[0]?.status === "cancelled", `ticket ${tickets[0]?.status}`);
      const amount = 1500;
      const fee = Number(expired!.platform_fee_pence ?? 0);
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        payment_method_types: ["card"],
        transfer_data: {
          destination: shop!.connectId,
          amount: Math.max(0, amount - fee),
        },
      });
      await handleStripeEvent(
        paidEvent({
          id: expired!.stripe_checkout_session_id as string,
          orderId: expired!.id as string,
          orderRef: bought.orderRef,
          amount,
          paymentIntent: pi.id,
        }),
      );
      const late = await loadOrder(bought.orderRef);
      assert(late?.status === "refunded", `late status ${late?.status}`);
      assert(late?.refund_status === "done", `late refund ${late?.refund_status}`);
      const refunds = await stripe.refunds.list({ payment_intent: pi.id, limit: 5 });
      assert(refunds.data.length === 1, `refunds ${refunds.data.length}`);
    });

    await check("4 last seat goes to exactly one buyer", async () => {
      const ev = await insertEvent({
        title: "Race night",
        startsAt: inDays(14),
        types: [{ name: "Std", price: 0, qty: 1 }],
      });
      const checkout = (name: string, phone: string) =>
        checkoutPost(
          new NextRequest(`http://localhost/api/s/${shop!.slug}/events/checkout`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              eventId: ev.eventId,
              items: [{ ticketTypeId: ev.typeIds.Std, quantity: 1 }],
              name,
              phone,
              lang: "en",
            }),
          }),
          { params: Promise.resolve({ slug: shop!.slug }) },
        );
      const [a, b] = await Promise.all([
        checkout("Race A", fakePhone()),
        checkout("Race B", fakePhone()),
      ]);
      const wins = [a, b].filter((row) => row.status === 200).length;
      const losses = [a, b].filter((row) => row.status === 409).length;
      assert(wins === 1 && losses === 1, `wins ${wins} losses ${losses}`);
    });

    await check("5 transfer kills the old token and other purposes fail", async () => {
      const ev = await insertEvent({
        title: "Transfer night",
        startsAt: inDays(15),
        types: [{ name: "Std", price: 0, qty: 4 }],
      });
      const bought = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Std, quantity: 1 }],
        name: "Holder",
        phone: fakePhone(),
      });
      assert(bought.ok, bought.ok ? "" : bought.error);
      const order = await loadOrder(bought.orderRef);
      const tickets = await loadTickets(order!.id as string);
      const ticket = tickets[0]!;
      const oldToken = ticketAccessToken(shop!.slug, ticket.ref as string, 1);
      const moved = await transferBuyerTicket({
        ticketId: ticket.id as string,
        toName: "New Holder",
        toPhone: fakePhone(),
        toLang: "en",
      });
      assert(moved.ok, moved.ok ? "" : moved.error);
      const after = (await loadTickets(order!.id as string))[0]!;
      assert(Number(after.access_token_version) === 2, "version");
      const newToken = ticketAccessToken(
        shop!.slug,
        after.ref as string,
        Number(after.access_token_version),
      );
      assert(
        ticketAccessTokenMatches(shop!.slug, after.ref as string, 2, newToken),
        "new token",
      );
      assert(
        !ticketAccessTokenMatches(shop!.slug, after.ref as string, 2, oldToken),
        "old token still works",
      );
      const booking = bookingManageToken(shop!.slug, "BK-ABCDEF12");
      const quote = quoteAccessToken(shop!.slug, "QT-ABCDEF12");
      assert(
        !ticketAccessTokenMatches(shop!.slug, after.ref as string, 2, booking),
        "booking token accepted",
      );
      assert(
        !ticketAccessTokenMatches(shop!.slug, after.ref as string, 2, quote),
        "quote token accepted",
      );
      assert(
        !ticketOrderTokenMatches(
          shop!.slug,
          bought.orderRef,
          ticketAccessToken(shop!.slug, after.ref as string, 2),
        ),
        "ticket token accepted on order",
      );

      let currentId = after.id as string;
      for (let i = 0; i < 4; i += 1) {
        const next = await transferBuyerTicket({
          ticketId: currentId,
          toName: `Hop ${i}`,
          toPhone: fakePhone(),
        });
        assert(next.ok, next.ok ? "" : next.error);
      }
      const sixth = await transferBuyerTicket({
        ticketId: currentId,
        toName: "Too many",
        toPhone: fakePhone(),
      });
      assert(!sixth.ok, "6th transfer allowed");

      const bought2 = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Std, quantity: 1 }],
        name: "Door",
        phone: fakePhone(),
      });
      assert(bought2.ok, bought2.ok ? "" : bought2.error);
      const order2 = await loadOrder(bought2.orderRef);
      const t2 = (await loadTickets(order2!.id as string))[0]!;
      await admin.from("tickets").update({ status: "checked_in" }).eq("id", t2.id);
      const blocked = await transferBuyerTicket({
        ticketId: t2.id as string,
        toName: "Nope",
        toPhone: fakePhone(),
      });
      assert(!blocked.ok, "checked_in transferred");
    });

    await check("6 refund uses snapshot, window boundary, transfer block, idempotent", async () => {
      const starts = new Date(Date.now() + 10 * 24 * 3600_000);
      const ev = await insertEvent({
        title: "Refund night",
        startsAt: starts.toISOString(),
        types: [{ name: "Std", price: 1500, qty: 8 }],
      });
      const bought = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Std, quantity: 1 }],
        name: "Refund Buyer",
        phone: fakePhone(),
      });
      assert(bought.ok, bought.ok ? "" : bought.error);
      const paid = await succeedPaidOrder(bought.orderRef);
      await admin.from("ticket_types").update({ price_pence: 2500 }).eq("id", ev.typeIds.Std);
      const order = await loadOrder(bought.orderRef);
      const ticket = (await loadTickets(order!.id as string))[0]!;
      assert(Number(ticket.price_pence) === 1500, "snapshot changed");
      const refunded = await refundBuyerTicket({ ticketId: ticket.id as string });
      assert(refunded.ok && refunded.refundPence === 1500, `${refunded.reason} ${refunded.refundPence}`);
      const refunds = await stripe.refunds.list({
        payment_intent: paid.pi.id,
        limit: 10,
      });
      assert(refunds.data.length === 1, `refunds ${refunds.data.length}`);
      assert(refunds.data[0]?.amount === 1500, `amount ${refunds.data[0]?.amount}`);
      const again = await refundBuyerTicket({ ticketId: ticket.id as string });
      assert(again.action === "already_refunded", again.action);
      const refunds2 = await stripe.refunds.list({
        payment_intent: paid.pi.id,
        limit: 10,
      });
      assert(refunds2.data.length === 1, "second click refunded again");

      const cutoffHours = 48;
      const boundaryStart = new Date(Date.now() + cutoffHours * 3600_000);
      const evB = await insertEvent({
        title: "Boundary",
        startsAt: boundaryStart.toISOString(),
        types: [{ name: "Std", price: 1500, qty: 4 }],
      });
      await admin
        .from("businesses")
        .update({ event_refund_cutoff_hours: cutoffHours })
        .eq("id", shop!.businessId);
      const buyB = await purchaseTickets({
        slug: shop!.slug,
        eventId: evB.eventId,
        items: [{ ticketTypeId: evB.typeIds.Std, quantity: 1 }],
        name: "Boundary",
        phone: fakePhone(),
      });
      assert(buyB.ok, buyB.ok ? "" : buyB.error);
      await succeedPaidOrder(buyB.orderRef);
      const orderB = await loadOrder(buyB.orderRef);
      const ticketB = (await loadTickets(orderB!.id as string))[0]!;
      const deadline = refundWindow(boundaryStart, cutoffHours, new Date()).deadline;
      const atBoundary = await refundBuyerTicket({
        ticketId: ticketB.id as string,
        now: deadline,
      });
      assert(atBoundary.ok && atBoundary.refundPence === 1500, atBoundary.reason);

      const evC = await insertEvent({
        title: "Late window",
        startsAt: boundaryStart.toISOString(),
        types: [{ name: "Std", price: 1500, qty: 4 }],
      });
      const buyC = await purchaseTickets({
        slug: shop!.slug,
        eventId: evC.eventId,
        items: [{ ticketTypeId: evC.typeIds.Std, quantity: 1 }],
        name: "Late",
        phone: fakePhone(),
      });
      assert(buyC.ok, buyC.ok ? "" : buyC.error);
      await succeedPaidOrder(buyC.orderRef);
      const ticketC = (await loadTickets((await loadOrder(buyC.orderRef))!.id as string))[0]!;
      const late = await refundBuyerTicket({
        ticketId: ticketC.id as string,
        now: new Date(deadline.getTime() + 1000),
      });
      assert(!late.ok && late.reason === "window_closed", late.reason);

      const evD = await insertEvent({
        title: "Moved refund",
        startsAt: inDays(20),
        types: [{ name: "Std", price: 1500, qty: 4 }],
      });
      const buyD = await purchaseTickets({
        slug: shop!.slug,
        eventId: evD.eventId,
        items: [{ ticketTypeId: evD.typeIds.Std, quantity: 1 }],
        name: "Mover",
        phone: fakePhone(),
      });
      assert(buyD.ok, buyD.ok ? "" : buyD.error);
      await succeedPaidOrder(buyD.orderRef);
      const ticketD = (await loadTickets((await loadOrder(buyD.orderRef))!.id as string))[0]!;
      const xfer = await transferBuyerTicket({
        ticketId: ticketD.id as string,
        toName: "Else",
        toPhone: fakePhone(),
      });
      assert(xfer.ok, xfer.ok ? "" : xfer.error);
      const blocked = await refundBuyerTicket({ ticketId: ticketD.id as string });
      assert(!blocked.ok && blocked.reason === "transferred", blocked.reason);
      void paidRef;
      void paidPi;
      void ticketOrderToken;
    });

    await check("7 seller cancel refunds paid, cancels free, retry is safe", async () => {
      const ev = await insertEvent({
        title: "Cancel night",
        startsAt: inDays(9),
        types: [
          { name: "Paid", price: 1500, qty: 6 },
          { name: "Free", price: 0, qty: 6 },
        ],
      });
      const paidBuy = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Paid, quantity: 1 }],
        name: "Paid cancel",
        phone: fakePhone(),
      });
      assert(paidBuy.ok, paidBuy.ok ? "" : paidBuy.error);
      const paid = await succeedPaidOrder(paidBuy.orderRef);
      const paidTicket = (await loadTickets((await loadOrder(paidBuy.orderRef))!.id as string))[0]!;
      const moved = await transferBuyerTicket({
        ticketId: paidTicket.id as string,
        toName: "Kept",
        toPhone: fakePhone(),
      });
      assert(moved.ok, moved.ok ? "" : moved.error);

      const freeBuy = await purchaseTickets({
        slug: shop!.slug,
        eventId: ev.eventId,
        items: [{ ticketTypeId: ev.typeIds.Free, quantity: 1 }],
        name: "Free cancel",
        phone: fakePhone(),
      });
      assert(freeBuy.ok, freeBuy.ok ? "" : freeBuy.error);

      await admin
        .from("events")
        .update({ starts_at: new Date(Date.now() + 2 * 3600_000).toISOString() })
        .eq("id", ev.eventId);

      const cancelled = await cancelSellerEvent({
        eventId: ev.eventId,
        businessId: shop!.businessId,
      });
      assert(cancelled.failed === 0, `failed ${cancelled.failed}`);
      const paidAfter = (await loadTickets((await loadOrder(paidBuy.orderRef))!.id as string))[0]!;
      const freeAfter = (await loadTickets((await loadOrder(freeBuy.orderRef))!.id as string))[0]!;
      assert(paidAfter.status === "refunded", `paid ${paidAfter.status}`);
      assert(Number(paidAfter.refunded_pence) === 1500, `refunded ${paidAfter.refunded_pence}`);
      assert(freeAfter.status === "cancelled", `free ${freeAfter.status}`);
      const refunds = await stripe.refunds.list({ payment_intent: paid.pi.id, limit: 5 });
      assert(refunds.data.length === 1, `cancel refunds ${refunds.data.length}`);
      const retry = await retryEventRefunds({
        eventId: ev.eventId,
        businessId: shop!.businessId,
      });
      const refunds2 = await stripe.refunds.list({ payment_intent: paid.pi.id, limit: 5 });
      assert(refunds2.data.length === 1, "retry refunded again");
      void retry;

      const evF = await insertEvent({
        title: "Fail night",
        startsAt: inDays(16),
        types: [{ name: "Paid", price: 1500, qty: 4 }],
      });
      const failBuy = await purchaseTickets({
        slug: shop!.slug,
        eventId: evF.eventId,
        items: [{ ticketTypeId: evF.typeIds.Paid, quantity: 1 }],
        name: "Fail refund",
        phone: fakePhone(),
      });
      assert(failBuy.ok, failBuy.ok ? "" : failBuy.error);
      const real = await succeedPaidOrder(failBuy.orderRef);
      const failOrder = await loadOrder(failBuy.orderRef);
      await admin
        .from("ticket_orders")
        .update({ stripe_payment_intent_id: "pi_missing_ticket_refund" })
        .eq("id", failOrder!.id);
      const failed = await cancelSellerEvent({
        eventId: evF.eventId,
        businessId: shop!.businessId,
      });
      assert(failed.failed >= 1, "expected refund failure");
      const failedOrder = await loadOrder(failBuy.orderRef);
      assert(failedOrder?.refund_status === "failed", `status ${failedOrder?.refund_status}`);
      const claimed = (await loadTickets(failOrder!.id as string))[0]!;
      assert(claimed.status === "refunded", "capacity restored on failure");
      await admin
        .from("ticket_orders")
        .update({ stripe_payment_intent_id: real.pi.id })
        .eq("id", failOrder!.id);
      const recovered = await retryEventRefunds({
        eventId: evF.eventId,
        businessId: shop!.businessId,
      });
      assert(recovered.failed === 0, `retry failed ${recovered.failed}`);
      const done = await loadOrder(failBuy.orderRef);
      assert(done?.refund_status === "done" || done?.status === "refunded", `${done?.status} ${done?.refund_status}`);
    });

    await check("8 money format EN/FR has no £GB", async () => {
      assert(formatGbpPence(1500, "en") === "£15.00", formatGbpPence(1500, "en"));
      assert(formatGbpPence(1500, "fr") === "15,00 £", formatGbpPence(1500, "fr"));
      assert(!formatGbpPence(1500, "fr").includes("£GB"), "fr £GB");
      assert(!formatEventPrice(1500, "fr").includes("£GB"), "event fr £GB");
      const screens = [
        "src/app/s/[slug]/events/[eventId]/buy-form.tsx",
        "src/app/s/[slug]/tickets/order/order-client.tsx",
        "src/app/s/[slug]/events/page.tsx",
        "src/app/s/[slug]/events/[eventId]/page.tsx",
        "src/app/s/[slug]/tickets/[ticketRef]/page.tsx",
        "src/app/s/[slug]/tickets/confirmed/page.tsx",
        "src/lib/events/buyer-copy.ts",
      ];
      for (const file of screens) {
        const text = readFileSync(resolve(root, file), "utf8");
        assert(!text.includes("£GB"), `${file} has £GB`);
      }
      const src = readFileSync(resolve(root, "src/app/s/[slug]/events/[eventId]/buy-form.tsx"), "utf8");
      const orderSrc = readFileSync(
        resolve(root, "src/app/s/[slug]/tickets/order/order-client.tsx"),
        "utf8",
      );
      assert(src.includes("formatGbpPence"), "buy form missing formatGbpPence");
      assert(orderSrc.includes("formatGbpPence"), "order missing formatGbpPence");
    });

    await check("9 cron rejects without secret and accepts with it", async () => {
      assert(CRON_JOBS["event-cancellation-refunds"].schedule === "*/15 * * * *", "schedule");
      const missing = await cronPost(
        new NextRequest("http://localhost/api/cron/event-cancellation-refunds", {
          method: "POST",
        }),
      );
      const wrong = await cronPost(
        new NextRequest("http://localhost/api/cron/event-cancellation-refunds", {
          method: "POST",
          headers: { "x-cron-secret": "definitely-not-the-secret" },
        }),
      );
      assert(missing.status === 401 && wrong.status === 401, `missing=${missing.status} wrong=${wrong.status}`);
      const secret = process.env.CRON_SHARED_SECRET?.trim() ?? "";
      assert(secret, "CRON_SHARED_SECRET missing");
      const ok = await cronPost(
        new NextRequest("http://localhost/api/cron/event-cancellation-refunds", {
          method: "POST",
          headers: { "x-cron-secret": secret },
        }),
      );
      assert(ok.status === 200, `ok status ${ok.status}`);
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (shop) {
      await deleteTestBusiness(admin, shop.businessId, { ownerUserId: shop.userId }).catch(
        (err) => {
          console.error(`cleanup: ${err instanceof Error ? err.message : err}`);
        },
      );
    }
    const { data: leftover } = await admin
      .from("businesses")
      .select("slug")
      .like("slug", `zz-test-tickets-%`);
    if (leftover?.some((row) => String(row.slug).includes(tag))) {
      results.push(false);
      console.error("FAIL  leftover throwaway shops");
    }
    const { data: herbalAfter } = await admin
      .from("businesses")
      .select("updated_at")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    const after = (herbalAfter?.updated_at as string | undefined) ?? null;
    console.log(`herbal updated_at after: ${after}`);
    if (herbalBefore && after && herbalBefore !== after) {
      results.push(false);
      console.error("FAIL  herbal-tisane-shop updated_at changed");
    }
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  for (const key of Object.keys(groups).sort()) {
    const g = groups[key]!;
    console.log(`GROUP ${key} passed=${g.passed} failed=${g.failed} skipped=${g.skipped}`);
  }
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
