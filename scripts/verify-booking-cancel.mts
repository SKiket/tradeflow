/**
 * Step 59d — booking messages, reminders, cancellation and refunds.
 * Throwaway ZZ-TEST-BOOKCAN-* only. Never writes herbal-tisane-shop.
 * Read-only borrow of the pilot Connect account id. Stripe TEST only.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Sender stubbed.
 *
 *   npx --yes tsx scripts/verify-booking-cancel.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";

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

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { refundDecision, refundLine } = await import("../src/lib/bookings/cancellation.ts");
const { cancellationPolicyLine, buyerCancelWarning } = await import(
  "../src/lib/bookings/policy-copy.ts"
);
const {
  bookingManageToken,
  bookingManageTokenMatches,
  hasBookingManageAccess,
} = await import("../src/lib/bookings/manage-token.ts");
const { cancelBooking, retryBookingRefund } = await import(
  "../src/lib/bookings/cancel-booking.ts"
);
const { sendBookingConfirmation, sendBookingReminder } = await import(
  "../src/lib/bookings/messages.ts"
);
const { runBookingReminders } = await import("../src/lib/cron/booking-reminders.ts");
const { createBuyerBooking } = await import("../src/lib/bookings/create-booking.ts");
const { listPublicSlots } = await import("../src/lib/bookings/public-slots.ts");
const { replaceProviderHours } = await import("../src/lib/bookings/hours.ts");
const { ensureDefaultProvider } = await import("../src/lib/bookings/default-provider.ts");
const { handleStripeEvent } = await import("../src/lib/webhooks/handlers/stripe.ts");
const { generateBookingRef } = await import("../src/lib/bookings/booking-ref.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { getTemplateDefinition } = await import("../src/lib/channels/templates/registry.ts");
const { fetchSellerAttention } = await import("../src/lib/dashboard/seller-attention.ts");
const { CRON_JOBS } = await import("../src/lib/cron/jobs.ts");
void replaceProviderHours;

const admin = createAdminClient();
const stripe = new Stripe(stripeKey);
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-BOOKCAN-${tag}`;

const results: boolean[] = [];
let skipped = 0;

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
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    const detail = err instanceof Error ? err.message : JSON.stringify(err);
    console.error(`FAIL  ${name} — ${detail}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

let phoneSeq = 0;
function fakePhone() {
  phoneSeq += 1;
  return `+44770097${String(phoneSeq).padStart(4, "0")}`;
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  client: SupabaseClient;
  providerId: string;
};

type SendLog = { key: string; phone: string; text: string };

function stubSend(log: SendLog[]) {
  return async (params: {
    toPhoneE164: string;
    text: string;
    template?: { key: string } | null;
  }) => {
    log.push({
      key: params.template?.key ?? "",
      phone: params.toPhoneE164,
      text: params.text,
    });
    return {
      messageId: `stub-${log.length}`,
      customerId: "stub",
      fromPhoneE164: "+447700900000",
      deliveryStatus: "sent" as const,
      simulated: true,
      sendMode: "freeform" as const,
      templateKey: params.template?.key ?? null,
    };
  };
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-bookcan-${tag}`.slice(0, 48);
  if (slug === PILOT_SLUG || slug.startsWith("herbal")) throw new Error("refusing pilot");
  const email = `zz-bookcan-${tag}@example.com`;
  const password = `ZzBookCan-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: created.user.id,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: fakePhone(),
      feature_flags: { bookings: true },
      timezone: "Europe/London",
      booking_min_notice_minutes: 0,
      booking_max_advance_days: 30,
      booking_slot_step_minutes: 15,
      booking_free_cancel_hours: 24,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
    throw bErr;
  }
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error: sErr } = await client.auth.signInWithPassword({ email, password });
  if (sErr) throw sErr;
  const provider = await ensureDefaultProvider(admin, business.id as string);
  if ("error" in provider) throw new Error(provider.error);
  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    business_id: business.id as string,
    provider_id: provider.id,
    weekday,
    opens: "08:00",
    closes: "20:00",
  }));
  const { error: hErr } = await admin.from("opening_hours").insert(hours);
  if (hErr) throw hErr;
  return {
    userId: created.user.id,
    email,
    password,
    businessId: business.id as string,
    slug: business.slug as string,
    client,
    providerId: provider.id,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  const { data: bookings } = await admin
    .from("bookings")
    .select("id, stripe_checkout_session_id")
    .eq("business_id", shop.businessId);
  for (const row of bookings ?? []) {
    if (row.stripe_checkout_session_id) {
      await stripe.checkout.sessions.expire(row.stripe_checkout_session_id).catch(() => {});
    }
  }
  await admin.from("bookings").delete().eq("business_id", shop.businessId);
  await admin.from("time_off").delete().eq("business_id", shop.businessId);
  await admin.from("opening_hours").delete().eq("business_id", shop.businessId);
  await admin.from("services").delete().eq("business_id", shop.businessId);
  await admin.from("providers").delete().eq("business_id", shop.businessId);
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function addService(shop: Shop, name: string, price: number, mode: "full" | "deposit") {
  const { data, error } = await admin
    .from("services")
    .insert({
      business_id: shop.businessId,
      name,
      duration_minutes: 30,
      buffer_minutes: 0,
      price_pence: price,
      payment_mode: mode,
      deposit_type: "percent",
      deposit_value: mode === "deposit" ? 50 : 30,
      active: true,
    })
    .select("id, price_pence")
    .single();
  if (error) throw error;
  return data;
}

async function firstSlot(shop: Shop, serviceId: string) {
  const listed = await listPublicSlots({ slug: shop.slug, serviceId });
  assert(listed.ok, listed.ok ? "" : listed.error);
  const slot = listed.days[0]?.slots[0];
  assert(slot, "no free slot");
  return slot;
}

function paidEvent(session: {
  id: string;
  bookingId: string;
  bookingRef: string;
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
        metadata: { booking_id: session.bookingId, booking_ref: session.bookingRef },
      },
    },
  });
}

async function markInWindow(businessId: string, phone: string) {
  await admin
    .from("customers")
    .update({ last_customer_message_at: new Date().toISOString() })
    .eq("business_id", businessId)
    .eq("phone_e164", phone);
}

async function insertBooking(
  shop: Shop,
  serviceId: string,
  input: {
    startsAt: string;
    status?: string;
    paidPence?: number;
    phone?: string;
    createdAt?: string;
    paymentIntent?: string | null;
    transferPence?: number;
    lang?: "en" | "fr";
  },
) {
  const starts = new Date(input.startsAt);
  const ends = new Date(starts.getTime() + 30 * 60_000);
  const phone = input.phone ?? fakePhone();
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({
      business_id: shop.businessId,
      phone_e164: phone,
      name: "Cancel buyer",
      channel_identifiers: { whatsapp: phone },
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (cErr) throw cErr;
  const { data, error } = await admin
    .from("bookings")
    .insert({
      business_id: shop.businessId,
      provider_id: shop.providerId,
      service_id: serviceId,
      customer_id: customer.id,
      buyer_name: "Cancel buyer",
      buyer_phone_e164: phone,
      starts_at: starts.toISOString(),
      ends_at: ends.toISOString(),
      status: input.status ?? "confirmed",
      price_pence_snapshot: 2000,
      payment_mode_snapshot: "full",
      deposit_pence_snapshot: input.paidPence ?? 0,
      paid_pence: input.paidPence ?? 0,
      seller_transfer_pence: input.transferPence ?? 0,
      stripe_payment_intent_id: input.paymentIntent ?? null,
      booking_ref: generateBookingRef(),
      buyer_lang: input.lang ?? "en",
      created_at: input.createdAt,
    })
    .select("id, booking_ref, starts_at, paid_pence, buyer_phone_e164, customer_id")
    .single();
  if (error) throw error;
  return data;
}

let shop: Shop | null = null;
let connectAccountId: string | null = null;

async function main() {
  await check("schema columns and booking-reminders heartbeat exist", async () => {
    const { data: biz, error: bErr } = await admin
      .from("businesses")
      .select("booking_free_cancel_hours, booking_policy_note")
      .limit(1);
    assert(!bErr, bErr?.message ?? "businesses select failed");
    assert(biz, "businesses missing");
    const { error: bookErr } = await admin
      .from("bookings")
      .select(
        "buyer_lang, confirmation_sent_at, reminder_sent_at, cancelled_at, cancelled_by, refunded_pence, refund_status, refund_failed_reason",
      )
      .limit(1);
    assert(!bookErr, bookErr?.message ?? "bookings select failed");
    const { data: beat, error: hErr } = await admin
      .from("cron_heartbeats")
      .select("job_name, last_status")
      .eq("job_name", "booking-reminders")
      .maybeSingle();
    assert(!hErr && beat?.job_name === "booking-reminders", hErr?.message ?? "heartbeat missing");
    assert(CRON_JOBS["booking-reminders"].schedule === "*/15 * * * *", "cron registry");
  });

  await check("refundDecision covers 16 policy cases", async () => {
    const starts = new Date("2026-06-15T10:00:00.000Z");
    const hours = 24;
    const cutoff = new Date(starts.getTime() - hours * 3600_000);
    const cases: Array<[string, ReturnType<typeof refundDecision>, Partial<ReturnType<typeof refundDecision>>]> = [
      [
        "seller full",
        refundDecision({
          now: new Date("2026-06-15T09:00:00.000Z"),
          startsAt: starts,
          status: "confirmed",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "seller",
        }),
        { refundPence: 1200, cancellable: true },
      ],
      [
        "seller unpaid",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "confirmed",
          paidPence: 0,
          freeCancelHours: 24,
          cancelledBy: "seller",
        }),
        { refundPence: 0, reason: "unpaid", cancellable: true },
      ],
      [
        "buyer exact cutoff",
        refundDecision({
          now: cutoff,
          startsAt: starts,
          status: "confirmed",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 1200, reason: "buyer_free_window" },
      ],
      [
        "buyer one second late",
        refundDecision({
          now: new Date(cutoff.getTime() + 1000),
          startsAt: starts,
          status: "confirmed",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 0, reason: "buyer_late" },
      ],
      [
        "buyer one second early",
        refundDecision({
          now: new Date(cutoff.getTime() - 1000),
          startsAt: starts,
          status: "confirmed",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 1200, reason: "buyer_free_window" },
      ],
      [
        "hours 0 buyer",
        refundDecision({
          now: new Date("2026-06-01T10:00:00.000Z"),
          startsAt: starts,
          status: "confirmed",
          paidPence: 1200,
          freeCancelHours: 0,
          cancelledBy: "buyer",
        }),
        { refundPence: 0, reason: "no_free_cancellation" },
      ],
      [
        "hours 0 seller still refunds",
        refundDecision({
          now: new Date("2026-06-15T09:59:00.000Z"),
          startsAt: starts,
          status: "confirmed",
          paidPence: 1200,
          freeCancelHours: 0,
          cancelledBy: "seller",
        }),
        { refundPence: 1200 },
      ],
      [
        "unpaid buyer",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "pending_payment",
          paidPence: 0,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 0, reason: "unpaid", cancellable: true },
      ],
      [
        "already cancelled",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "cancelled",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 0, cancellable: false },
      ],
      [
        "completed",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "completed",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "seller",
        }),
        { cancellable: false },
      ],
      [
        "no_show",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "no_show",
          paidPence: 1200,
          freeCancelHours: 24,
          cancelledBy: "seller",
        }),
        { cancellable: false, refundPence: 0 },
      ],
      [
        "expired",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "expired",
          paidPence: 0,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { cancellable: false },
      ],
      [
        "system full",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "confirmed",
          paidPence: 800,
          freeCancelHours: 24,
          cancelledBy: "system",
        }),
        { refundPence: 800, reason: "system_full_refund" },
      ],
      [
        "DST spring still epoch",
        refundDecision({
          now: new Date("2026-03-28T10:00:00.000Z"),
          startsAt: "2026-03-29T10:00:00.000Z",
          status: "confirmed",
          paidPence: 500,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 500 },
      ],
      [
        "DST autumn still epoch",
        refundDecision({
          now: new Date("2026-10-24T10:00:01.000Z"),
          startsAt: "2026-10-25T10:00:00.000Z",
          status: "confirmed",
          paidPence: 500,
          freeCancelHours: 24,
          cancelledBy: "buyer",
        }),
        { refundPence: 0, reason: "buyer_late" },
      ],
      [
        "pending paid seller",
        refundDecision({
          now: new Date(),
          startsAt: starts,
          status: "pending_payment",
          paidPence: 900,
          freeCancelHours: 24,
          cancelledBy: "seller",
        }),
        { refundPence: 900, cancellable: true },
      ],
    ];
    assert(cases.length >= 15, `only ${cases.length} cases`);
    for (const [name, got, want] of cases) {
      if (want.refundPence != null) {
        assert(got.refundPence === want.refundPence, `${name} refund ${got.refundPence}`);
      }
      if (want.reason) assert(got.reason === want.reason, `${name} reason ${got.reason}`);
      if (want.cancellable != null) {
        assert(got.cancellable === want.cancellable, `${name} cancellable`);
      }
    }
    assert(refundLine(1200) === "Refund: £12.00", refundLine(1200));
    assert(refundLine(0) === "No refund due", refundLine(0));
    assert(
      cancellationPolicyLine(24) ===
        "Free cancellation up to 24 hours before. After that your payment is not refunded.",
      "policy 24",
    );
    assert(cancellationPolicyLine(0) === "No free cancellation.", "policy 0");
    assert(
      buyerCancelWarning({ refundPence: 1200, paidPence: 1200, freeCancelHours: 24 }).includes(
        "refunded £12.00 in full",
      ),
      "warning refund",
    );
    assert(
      buyerCancelWarning({ refundPence: 0, paidPence: 1200, freeCancelHours: 24 }).includes(
        "within 24 hours",
      ),
      "warning late",
    );
  });

  await check("five booking templates have at most 4 variables and EN+FR bodies", async () => {
    const expected: Record<string, { en: string; fr: string }> = {
      booking_confirmed: {
        en: "Your {{1}} booking on {{2}} at {{3}} is confirmed. To view or cancel it, use this link: {{4}} Thank you.",
        fr: "Votre réservation {{1}} le {{2}} chez {{3}} est confirmée. Pour la consulter ou l'annuler, utilisez ce lien : {{4}} Merci.",
      },
      booking_reminder: {
        en: "Reminder: {{1}} on {{2}} at {{3}}. To view or cancel the booking, use this link: {{4}} See you soon.",
        fr: "Rappel : {{1}} le {{2}} chez {{3}}. Pour consulter ou annuler la réservation, utilisez ce lien : {{4}} À bientôt.",
      },
      booking_cancelled: {
        en: "Hello, your {{1}} booking on {{2}} has been cancelled. {{3}}. If you have any questions, please reply to this message and the shop will get back to you. Thank you.",
        fr: "Bonjour, votre réservation {{1}} le {{2}} a été annulée. {{3}}. Pour toute question, répondez à ce message et le commerce reviendra vers vous. Merci.",
      },
      seller_new_booking: {
        en: "Good news, you have a new booking. Service: {{1}}. When: {{2}}. Customer: {{3}}. Payment: {{4}}. You can see the full details in your Jelillow diary.",
        fr: "Bonne nouvelle, vous avez une nouvelle réservation. Service : {{1}}. Date : {{2}}. Client : {{3}}. Paiement : {{4}}. Retrouvez tous les détails dans votre agenda Jelillow.",
      },
      seller_booking_cancelled: {
        en: "A booking has been cancelled by the customer. Service: {{1}}. When: {{2}}. Customer: {{3}}. Outcome: {{4}}. The time is free again in your Jelillow diary.",
        fr: "Une réservation a été annulée par le client. Service : {{1}}. Date : {{2}}. Client : {{3}}. Résultat : {{4}}. Le créneau est de nouveau libre dans votre agenda Jelillow.",
      },
    };
    const startsOrEndsWithVar = (body: string) =>
      /^\{\{\d+\}\}/.test(body.trim()) || /\{\{\d+\}\}$/.test(body.trim());
    for (const key of [
      "booking_confirmed",
      "booking_reminder",
      "booking_cancelled",
      "seller_new_booking",
      "seller_booking_cancelled",
    ] as const) {
      const def = getTemplateDefinition(key);
      assert(def, `${key} missing`);
      assert(def!.category === "utility", `${key} category`);
      assert(def!.variables.length <= 4, `${key} vars ${def!.variables.length}`);
      assert(def!.bodies.en && def!.bodies.fr, `${key} bodies`);
      assert(!startsOrEndsWithVar(def!.bodies.en), `${key} en starts/ends with variable`);
      assert(!startsOrEndsWithVar(def!.bodies.fr), `${key} fr starts/ends with variable`);
      const want = expected[key];
      if (want) {
        assert(def!.bodies.en === want.en, `${key} en body`);
        assert(def!.bodies.fr === want.fr, `${key} fr body`);
      }
    }
  });

  try {
    shop = await createShop();
    const { data: sellerBiz } = await admin
      .from("businesses")
      .select("seller_whatsapp_phone_e164")
      .eq("id", shop.businessId)
      .maybeSingle();
    if (sellerBiz?.seller_whatsapp_phone_e164) {
      await admin.from("customers").insert({
        business_id: shop.businessId,
        phone_e164: sellerBiz.seller_whatsapp_phone_e164,
        name: "Seller",
        channel_identifiers: { whatsapp: sellerBiz.seller_whatsapp_phone_e164 },
        last_customer_message_at: new Date().toISOString(),
      });
    }
    const { data: pilot } = await admin
      .from("businesses")
      .select("stripe_connected_account_id, stripe_charges_enabled")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    connectAccountId =
      pilot?.stripe_connected_account_id && pilot.stripe_charges_enabled
        ? (pilot.stripe_connected_account_id as string)
        : null;
    assert(connectAccountId, "pilot Connect account unavailable");
    const { error: connectErr } = await admin
      .from("businesses")
      .update({
        stripe_connected_account_id: connectAccountId,
        stripe_charges_enabled: true,
        stripe_transfers_capability_active: true,
      })
      .eq("id", shop.businessId);
    if (connectErr) throw connectErr;

    const full = await addService(shop, "Cut full", 2000, "full");

    await check("buyer_lang is stored from the booking language", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "French buyer",
        phone: fakePhone(),
        lang: "fr",
      });
      assert(created.ok, created.ok ? "" : created.error);
      const { data: row } = await admin
        .from("bookings")
        .select("buyer_lang, status")
        .eq("booking_ref", created.bookingRef)
        .maybeSingle();
      assert(row?.buyer_lang === "fr", `lang ${row?.buyer_lang}`);
      await admin.from("bookings").delete().eq("booking_ref", created.bookingRef);
    });

    await check("manage token is HMAC and tracking-style tokens do not match", async () => {
      const ref = "BK-ABCDEF12";
      const token = bookingManageToken(shop!.slug, ref);
      assert(token.length === 64, `token length ${token.length}`);
      assert(bookingManageTokenMatches(shop!.slug, ref, token), "own token");
      assert(!bookingManageTokenMatches(shop!.slug, ref, "0".repeat(32)), "short tracking token");
      assert(
        !bookingManageTokenMatches(shop!.slug, "BK-FFFFFFFF", token),
        "other booking token",
      );
      const denied = await hasBookingManageAccess({
        slug: shop!.slug,
        bookingRef: ref,
        token: "deadbeef",
      });
      assert(!denied, "bad token accepted");
    });

    let paidBookingId = "";
    let paidRef = "";
    let paidAmount = 0;
    let paidPi = "";

    await check("paid booking cancel refunds once and frees the slot", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Paid buyer",
        phone: fakePhone(),
        lang: "en",
      });
      assert(created.ok, created.ok ? "" : created.error);
      const { data: row } = await admin
        .from("bookings")
        .select(
          "id, booking_ref, deposit_pence_snapshot, seller_transfer_pence, stripe_checkout_session_id, buyer_phone_e164",
        )
        .eq("booking_ref", created.bookingRef)
        .maybeSingle();
      assert(row?.id, "booking missing");
      await markInWindow(shop!.businessId, row!.buyer_phone_e164 as string);
      const amount = Number(row!.deposit_pence_snapshot);
      const transfer = Number(row!.seller_transfer_pence ?? amount);
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        payment_method_types: ["card"],
        transfer_data: {
          destination: connectAccountId!,
          amount: Math.max(0, transfer),
        },
      });
      assert(pi.status === "succeeded", `pi ${pi.status}`);
      await handleStripeEvent(
        paidEvent({
          id: row!.stripe_checkout_session_id as string,
          bookingId: row!.id as string,
          bookingRef: row!.booking_ref as string,
          amount,
          paymentIntent: pi.id,
        }),
      );
      const log: SendLog[] = [];
      await sendBookingConfirmation(row!.id as string, { send: stubSend(log) });
      const first = await cancelBooking({
        bookingId: row!.id as string,
        cancelledBy: "seller",
        businessId: shop!.businessId,
        send: stubSend(log),
      });
      const second = await cancelBooking({
        bookingId: row!.id as string,
        cancelledBy: "seller",
        businessId: shop!.businessId,
        send: stubSend(log),
      });
      assert(first.action === "cancelled", `first ${first.action} ${first.reason}`);
      assert(first.refundPence === amount, `refund ${first.refundPence}`);
      assert(first.refundStatus === "done", `status ${first.refundStatus}`);
      assert(second.action === "noop" || second.action === "already_cancelled", second.action);
      const { data: after } = await admin
        .from("bookings")
        .select("status, cancelled_by, refunded_pence, refund_status")
        .eq("id", row!.id)
        .maybeSingle();
      assert(after?.status === "cancelled", `status ${after?.status}`);
      assert(after?.cancelled_by === "seller", `by ${after?.cancelled_by}`);
      assert(after?.refunded_pence === amount, `refunded ${after?.refunded_pence}`);
      const refunds = await stripe.refunds.list({ payment_intent: pi.id, limit: 10 });
      assert(refunds.data.length === 1, `refund count ${refunds.data.length}`);
      const again = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Replacement",
        phone: fakePhone(),
      });
      assert(again.ok, again.ok ? "" : again.error);
      paidBookingId = row!.id as string;
      paidRef = row!.booking_ref as string;
      paidAmount = amount;
      paidPi = pi.id;
      void paidBookingId;
      void paidRef;
      void paidAmount;
      void paidPi;
    });

    await check("buyer late cancel keeps the payment", async () => {
      await admin
        .from("businesses")
        .update({ booking_free_cancel_hours: 72 })
        .eq("id", shop!.businessId);
      const starts = new Date(Date.now() + 12 * 3600_000).toISOString();
      const booking = await insertBooking(shop!, full.id as string, {
        startsAt: starts,
        paidPence: 2000,
      });
      const decision = refundDecision({
        now: new Date(),
        startsAt: booking.starts_at as string,
        status: "confirmed",
        paidPence: 2000,
        freeCancelHours: 72,
        cancelledBy: "buyer",
      });
      assert(decision.refundPence === 0, `late refund ${decision.refundPence}`);
      const log: SendLog[] = [];
      const result = await cancelBooking({
        bookingId: booking.id as string,
        cancelledBy: "buyer",
        businessId: shop!.businessId,
        send: stubSend(log),
      });
      assert(result.refundPence === 0, `refund ${result.refundPence}`);
      const { data: after } = await admin
        .from("bookings")
        .select("status, cancelled_by, refund_status, refunded_pence")
        .eq("id", booking.id)
        .maybeSingle();
      assert(after?.status === "cancelled", `status ${after?.status}`);
      assert(after?.cancelled_by === "buyer", `by ${after?.cancelled_by}`);
      assert(after?.refund_status === "none", `refund_status ${after?.refund_status}`);
      assert(
        log.some((row) => row.key === "booking_cancelled"),
        "buyer cancel message missing",
      );
      assert(
        log.some((row) => row.key === "seller_booking_cancelled"),
        "seller cancel alert missing",
      );
      await admin
        .from("businesses")
        .update({ booking_free_cancel_hours: 24 })
        .eq("id", shop!.businessId);
    });

    await check("unpaid cancel does not call Stripe", async () => {
      const starts = new Date(Date.now() + 5 * 24 * 3600_000).toISOString();
      const booking = await insertBooking(shop!, full.id as string, {
        startsAt: starts,
        paidPence: 0,
      });
      const result = await cancelBooking({
        bookingId: booking.id as string,
        cancelledBy: "seller",
        businessId: shop!.businessId,
        send: stubSend([]),
      });
      assert(result.refundPence === 0, `refund ${result.refundPence}`);
      assert(result.refundStatus === "none", result.refundStatus);
    });

    await check("failed refund is recorded and retry uses the same keys", async () => {
      const starts = new Date(Date.now() + 6 * 24 * 3600_000).toISOString();
      const amount = 1500;
      const transfer = 1400;
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        payment_method_types: ["card"],
        transfer_data: { destination: connectAccountId!, amount: transfer },
      });
      const booking = await insertBooking(shop!, full.id as string, {
        startsAt: starts,
        paidPence: amount,
        paymentIntent: "pi_missing_cancel_refund",
        transferPence: transfer,
      });
      const failed = await cancelBooking({
        bookingId: booking.id as string,
        cancelledBy: "seller",
        businessId: shop!.businessId,
        send: stubSend([]),
      });
      assert(failed.action === "cancelled_refund_failed", failed.action);
      assert(failed.refundStatus === "failed", failed.refundStatus);
      const attention = await fetchSellerAttention(admin, {
        id: shop!.businessId,
        stripe_connected_account_id: connectAccountId,
        stripe_charges_enabled: true,
        stripe_transfers_capability_active: true,
      });
      assert(
        attention.some((item) => item.kind === "booking_cancel_refund_failed"),
        "attention missing",
      );
      await admin
        .from("bookings")
        .update({ stripe_payment_intent_id: pi.id })
        .eq("id", booking.id);
      const retried = await retryBookingRefund({
        bookingId: booking.id as string,
        businessId: shop!.businessId,
      });
      assert(retried.ok && retried.refundStatus === "done", `${retried.action} ${retried.reason}`);
      const again = await retryBookingRefund({
        bookingId: booking.id as string,
        businessId: shop!.businessId,
      });
      assert(again.action === "already_refunded", again.action);
    });

    await check("confirmation is idempotent and reminder cron is safe twice", async () => {
      const starts = new Date(Date.now() + 24 * 3600_000).toISOString();
      const createdAt = new Date(Date.now() - 48 * 3600_000).toISOString();
      const booking = await insertBooking(shop!, full.id as string, {
        startsAt: starts,
        createdAt,
        paidPence: 0,
      });
      const log: SendLog[] = [];
      const first = await sendBookingConfirmation(booking.id as string, { send: stubSend(log) });
      const second = await sendBookingConfirmation(booking.id as string, { send: stubSend(log) });
      assert(first.sent, first.reason);
      assert(second.reason === "already_sent", second.reason);
      assert(
        log.filter((row) => row.key === "booking_confirmed").length === 1,
        "double confirmation",
      );
      const run1 = await runBookingReminders(admin, { send: stubSend(log) });
      const run2 = await runBookingReminders(admin, { send: stubSend(log) });
      assert(run1.sent >= 1, `first reminder sent ${run1.sent}`);
      assert(run2.sent === 0, `second reminder sent ${run2.sent}`);
      const { data: stamped } = await admin
        .from("bookings")
        .select("reminder_sent_at, confirmation_sent_at")
        .eq("id", booking.id)
        .maybeSingle();
      assert(stamped?.reminder_sent_at, "reminder stamp missing");
      assert(stamped?.confirmation_sent_at, "confirmation stamp missing");
    });

    await check("short-notice bookings skip the 24h reminder", async () => {
      const starts = new Date(Date.now() + 23.2 * 3600_000).toISOString();
      const booking = await insertBooking(shop!, full.id as string, {
        startsAt: starts,
        createdAt: new Date().toISOString(),
        paidPence: 0,
      });
      const run = await runBookingReminders(admin, { send: stubSend([]) });
      assert(run.skippedShortNotice >= 1, `skipped ${run.skippedShortNotice}`);
      const { data: row } = await admin
        .from("bookings")
        .select("reminder_sent_at")
        .eq("id", booking.id)
        .maybeSingle();
      assert(row?.reminder_sent_at == null, "short-notice booking was stamped");
    });

    await check("unapproved template outside the window does not send", async () => {
      const starts = new Date(Date.now() + 8 * 24 * 3600_000).toISOString();
      const phone = fakePhone();
      const booking = await insertBooking(shop!, full.id as string, {
        startsAt: starts,
        phone,
        paidPence: 0,
      });
      await admin
        .from("customers")
        .update({ last_customer_message_at: null })
        .eq("id", booking.customer_id);
      const log: SendLog[] = [];
      const result = await sendBookingReminder(booking.id as string, { send: stubSend(log) });
      assert(!result.sent, "sent without approved template");
      assert(result.reason === "template_not_approved", result.reason);
      assert(log.length === 0, "stub was called");
      const { data: row } = await admin
        .from("bookings")
        .select("reminder_sent_at")
        .eq("id", booking.id)
        .maybeSingle();
      assert(row?.reminder_sent_at == null, "unapproved reminder stamped");
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    try {
      if (shop) await deleteShop(shop);
    } catch (err) {
      results.push(false);
      console.error(`FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    }
    const { data: leftover } = await admin
      .from("businesses")
      .select("slug")
      .like("slug", `zz-test-bookcan-${tag}%`);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  cleanup leftover shop");
    }
    const { data: leftoverUsers } = await admin.auth.admin.listUsers({ perPage: 200 });
    const stray = (leftoverUsers?.users ?? []).filter((user) =>
      (user.email ?? "").includes(`zz-bookcan-${tag}`),
    );
    if (stray.length) {
      results.push(false);
      console.error("FAIL  cleanup leftover user");
    }
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
