/**
 * Step 59c — buyer booking page, payment, and late-payment refund.
 * Throwaway ZZ-TEST-BOOKPAY-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 *
 *   npx --yes tsx scripts/verify-booking-payment.mts
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const RATE_PORT = "3059";
const RATE_BASE = `http://localhost:${RATE_PORT}`;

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

const { amountDueNowPence } = await import("../src/lib/bookings/payment-due.ts");
const { createBuyerBooking, previewBookingAmount } = await import(
  "../src/lib/bookings/create-booking.ts"
);
const { listPublicSlots } = await import("../src/lib/bookings/public-slots.ts");
const { loadConfirmedBooking } = await import("../src/lib/bookings/confirmed.ts");
const { replaceProviderHours } = await import("../src/lib/bookings/hours.ts");
const { ensureDefaultProvider } = await import("../src/lib/bookings/default-provider.ts");
const { handleStripeEvent } = await import("../src/lib/webhooks/handlers/stripe.ts");
const { generateBookingRef } = await import("../src/lib/bookings/booking-ref.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { getStripe } = await import("../src/lib/stripe/client.ts");
const {
  AUTO_REFUND_NOTE,
  REVERSAL_FAILED_NOTE,
  SYSTEM_NOTE_SEPARATOR,
} = await import("../src/lib/bookings/payments.ts");
const { fetchSellerAttention } = await import("../src/lib/dashboard/seller-attention.ts");

const admin = createAdminClient();
const stripe = new Stripe(stripeKey);
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-BOOKPAY-${tag}`;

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

function sleep(ms: number) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

let phoneSeq = 0;
function fakePhone() {
  phoneSeq += 1;
  return `+44770096${String(phoneSeq).padStart(4, "0")}`;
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

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-bookpay-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG || slug.startsWith("herbal")) throw new Error("refusing pilot");
  const email = `zz-bookpay-${tag}-${suffix}@example.com`;
  const password = `ZzBookPay-${tag}!aA1`;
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
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      feature_flags: { bookings: true },
      timezone: "Europe/London",
      booking_min_notice_minutes: 0,
      booking_max_advance_days: 30,
      booking_slot_step_minutes: 15,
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

async function connectStripe(shop: Shop, accountId: { current: string | null }) {
  const account = await stripe.accounts.create({
    type: "custom",
    country: "GB",
    email: shop.email,
    business_type: "individual",
    capabilities: { transfers: { requested: true } },
    business_profile: {
      mcc: "5734",
      product_description: "Jelillow test seller",
      url: "https://jelillow.com",
    },
    individual: {
      first_name: "Test",
      last_name: "Seller",
      email: shop.email,
      phone: "+447700904001",
      dob: { day: 1, month: 1, year: 1990 },
      address: {
        line1: "10 Downing Street",
        city: "London",
        postal_code: "SW1A 2AA",
        country: "GB",
      },
    },
    external_account: {
      object: "bank_account",
      country: "GB",
      currency: "gbp",
      account_holder_name: "Test Seller",
      account_holder_type: "individual",
      routing_number: "108800",
      account_number: "00012345",
    },
    tos_acceptance: { date: Math.floor(Date.now() / 1000), ip: "127.0.0.1" },
  });
  accountId.current = account.id;
  let snapshot = account;
  let transfers = snapshot.capabilities?.transfers;
  for (let i = 0; i < 80 && transfers !== "active"; i += 1) {
    await sleep(2000);
    snapshot = await stripe.accounts.retrieve(account.id);
    transfers = snapshot.capabilities?.transfers;
  }
  assert(
    transfers === "active",
    `connected account transfers ${transfers} due=${JSON.stringify(snapshot.requirements?.currently_due ?? [])} disabled=${snapshot.requirements?.disabled_reason ?? ""}`,
  );
  const { error } = await admin
    .from("businesses")
    .update({
      stripe_connected_account_id: account.id,
      stripe_charges_enabled: true,
      stripe_transfers_capability_active: true,
    })
    .eq("id", shop.businessId);
  if (error) throw error;
}

async function deleteShop(shop: Shop, accountId: string | null) {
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
  if (accountId) {
    await stripe.accounts.del(accountId).catch((err) => {
      console.error(`cleanup account: ${(err as Error).message}`);
    });
  }
}

async function addService(
  shop: Shop,
  input: {
    name: string;
    price: number;
    mode: "full" | "deposit";
    depositType?: "percent" | "fixed";
    depositValue?: number;
  },
) {
  const { data, error } = await admin
    .from("services")
    .insert({
      business_id: shop.businessId,
      name: input.name,
      duration_minutes: 30,
      buffer_minutes: 0,
      price_pence: input.price,
      payment_mode: input.price === 0 ? "full" : input.mode,
      deposit_type: input.depositType ?? "percent",
      deposit_value: input.price === 0 ? 0 : (input.depositValue ?? 30),
      active: true,
    })
    .select("id, price_pence, payment_mode, deposit_type, deposit_value")
    .single();
  if (error) throw error;
  return data;
}

async function firstSlot(shop: Shop, serviceId: string) {
  const slots = await freeSlots(shop, serviceId, 1);
  return slots[0]!;
}

async function freeSlots(shop: Shop, serviceId: string, count: number) {
  const listed = await listPublicSlots({ slug: shop.slug, serviceId });
  assert(listed.ok, listed.ok ? "" : listed.error);
  const slots = listed.days.flatMap((day) => day.slots);
  assert(slots.length >= count, `need ${count} free slots, got ${slots.length}`);
  return slots.slice(0, count);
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

let shop: Shop | null = null;
let shopB: Shop | null = null;
const accountId = { current: null as string | null };
let rateServer: ReturnType<typeof spawn> | null = null;

async function main() {
  try {
    shop = await createShop("a");
    shopB = await createShop("b");
    await connectStripe(shop, accountId);

    const deposit = await addService(shop, {
      name: "Cut deposit",
      price: 4000,
      mode: "deposit",
      depositType: "percent",
      depositValue: 25,
    });
    const full = await addService(shop, { name: "Cut full", price: 3500, mode: "full" });
    const free = await addService(shop, { name: "Consult free", price: 0, mode: "full" });

    await check("amount due for deposit, full, override-full, free", async () => {
      assert(
        amountDueNowPence({
          pricePence: 4000,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 25,
        }) === 1000,
        "deposit 25% of 4000 should be 1000",
      );
      assert(
        amountDueNowPence({
          pricePence: 3500,
          paymentMode: "full",
          depositType: "percent",
          depositValue: 30,
        }) === 3500,
        "full should be 3500",
      );
      assert(
        amountDueNowPence({
          pricePence: 4000,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 25,
          customerOverride: "full",
        }) === 4000,
        "override full should be 4000",
      );
      assert(
        amountDueNowPence({
          pricePence: 0,
          paymentMode: "full",
          depositType: "percent",
          depositValue: 0,
        }) === 0,
        "free should be 0",
      );
      const phone = fakePhone();
      await admin.from("customers").insert({
        business_id: shop!.businessId,
        phone_e164: phone,
        name: "Override",
        booking_payment_override: "full",
      });
      const preview = await previewBookingAmount({
        slug: shop!.slug,
        serviceId: deposit.id as string,
        phone,
      });
      assert(preview.ok, preview.ok ? "" : preview.error);
      assert(preview.dueNowPence === 4000, `override preview ${preview.dueNowPence}`);
    });

    let heldSlot = "";
    let heldSessionId = "";
    let heldBookingId = "";
    let heldRef = "";
    let heldDue = 0;

    await check("create-booking holds the slot; second buyer gets the friendly conflict", async () => {
      heldSlot = await firstSlot(shop!, deposit.id as string);
      const first = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: deposit.id as string,
        startsAt: heldSlot,
        name: "Buyer One",
        phone: fakePhone(),
      });
      assert(first.ok, first.ok ? "" : first.error);
      assert(first.checkoutUrl, "missing checkout url");
      assert(/^BK-[0-9A-F]{8}$/.test(first.bookingRef), `ref ${first.bookingRef}`);
      heldDue = first.dueNowPence;
      heldRef = first.bookingRef;
      const { data: row } = await admin
        .from("bookings")
        .select("id, status, stripe_checkout_session_id, hold_expires_at")
        .eq("booking_ref", first.bookingRef)
        .maybeSingle();
      assert(row?.status === "pending_payment", "hold not pending");
      heldBookingId = row!.id as string;
      heldSessionId = row!.stripe_checkout_session_id as string;
      const second = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: deposit.id as string,
        startsAt: heldSlot,
        name: "Buyer Two",
        phone: fakePhone(),
      });
      assert(!second.ok, "second buyer booked the held slot");
      assert(second.status === 409, `status ${second.status}`);
      assert(
        second.error === "That time was just taken, please pick another",
        second.error,
      );
    });

    await check("the same slot for a different provider is not affected", async () => {
      const { data: other, error } = await admin
        .from("providers")
        .insert({
          business_id: shop!.businessId,
          name: "Chair 2",
          active: true,
          sort_order: 1,
        })
        .select("id")
        .single();
      if (error) throw error;
      const start = new Date(heldSlot);
      const end = new Date(start.getTime() + 30 * 60_000);
      const { error: insErr } = await admin.from("bookings").insert({
        business_id: shop!.businessId,
        provider_id: other.id,
        service_id: deposit.id,
        buyer_name: "Other chair",
        buyer_phone_e164: fakePhone(),
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        status: "confirmed",
        price_pence_snapshot: 4000,
        payment_mode_snapshot: "deposit",
        deposit_pence_snapshot: 1000,
        paid_pence: 1000,
        booking_ref: generateBookingRef(),
      });
      if (insErr) throw insErr;
    });

    await check("stale expired hold is cleared on insert", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const start = new Date(slot);
      const end = new Date(start.getTime() + 30 * 60_000);
      const { error } = await admin.from("bookings").insert({
        business_id: shop!.businessId,
        provider_id: shop!.providerId,
        service_id: full.id,
        buyer_name: "Stale",
        buyer_phone_e164: fakePhone(),
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        status: "pending_payment",
        price_pence_snapshot: 3500,
        payment_mode_snapshot: "full",
        deposit_pence_snapshot: 3500,
        paid_pence: 0,
        booking_ref: generateBookingRef(),
        hold_expires_at: new Date(Date.now() - 60_000).toISOString(),
      });
      if (error) throw error;
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "After stale",
        phone: fakePhone(),
      });
      assert(created.ok, created.ok ? "" : created.error);
    });

    await check("session expires_at equals the hold expiry and is >= 30 minutes", async () => {
      const { data: row } = await admin
        .from("bookings")
        .select("hold_expires_at, stripe_checkout_session_id, created_at")
        .eq("id", heldBookingId)
        .maybeSingle();
      assert(row?.hold_expires_at && row.stripe_checkout_session_id, "missing hold or session");
      const session = await getStripe().checkout.sessions.retrieve(
        row!.stripe_checkout_session_id as string,
      );
      const holdUnix = Math.floor(Date.parse(row!.hold_expires_at as string) / 1000);
      assert(session.expires_at === holdUnix, `expires ${session.expires_at} hold ${holdUnix}`);
      const createdUnix = Math.floor(Date.parse(row!.created_at as string) / 1000);
      assert(
        (session.expires_at ?? 0) - createdUnix >= 30 * 60,
        `session shorter than 30 minutes`,
      );
    });

    await check("paid webhook confirms exactly once even when delivered twice", async () => {
      const event = paidEvent({
        id: heldSessionId,
        bookingId: heldBookingId,
        bookingRef: heldRef,
        amount: heldDue,
        paymentIntent: `pi_test_${tag}`,
      });
      const first = await handleStripeEvent(event);
      const second = await handleStripeEvent(event);
      assert(first.status === 200 && second.status === 200, "webhook status");
      const { data: row } = await admin
        .from("bookings")
        .select("status, paid_pence, hold_expires_at")
        .eq("id", heldBookingId)
        .maybeSingle();
      assert(row?.status === "confirmed", `status ${row?.status}`);
      assert(row?.paid_pence === heldDue, `paid ${row?.paid_pence}`);
      assert(row?.hold_expires_at == null, "hold not cleared");
    });

    await check("fee and seller transfer are stored and add up to the amount", async () => {
      const { data: row } = await admin
        .from("bookings")
        .select("application_fee_pence, seller_transfer_pence, deposit_pence_snapshot")
        .eq("id", heldBookingId)
        .maybeSingle();
      const fee = Number(row?.application_fee_pence ?? -1);
      const transfer = Number(row?.seller_transfer_pence ?? -1);
      const amount = Number(row?.deposit_pence_snapshot ?? 0);
      assert(fee >= 0 && transfer >= 0, "fee or transfer missing");
      assert(fee + transfer === amount, `fee ${fee} + transfer ${transfer} != ${amount}`);
    });

    await check("free service confirms without a session", async () => {
      const slot = await firstSlot(shop!, free.id as string);
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: free.id as string,
        startsAt: slot,
        name: "Free buyer",
        phone: fakePhone(),
      });
      assert(created.ok, created.ok ? "" : created.error);
      assert(created.confirmed, "free booking not confirmed");
      assert(!created.checkoutUrl, "free booking created a session");
      const { data: row } = await admin
        .from("bookings")
        .select("status, stripe_checkout_session_id")
        .eq("booking_ref", created.bookingRef)
        .maybeSingle();
      assert(row?.status === "confirmed", `status ${row?.status}`);
      assert(!row?.stripe_checkout_session_id, "session saved on free booking");
    });

    await check("expired session frees the slot", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Expire me",
        phone: fakePhone(),
      });
      assert(created.ok, created.ok ? "" : created.error);
      const { data: row } = await admin
        .from("bookings")
        .select("id, stripe_checkout_session_id, booking_ref")
        .eq("booking_ref", created.bookingRef)
        .maybeSingle();
      const result = await handleStripeEvent(
        JSON.stringify({
          id: `evt_${randomUUID()}`,
          object: "event",
          type: "checkout.session.expired",
          data: {
            object: {
              id: row!.stripe_checkout_session_id,
              object: "checkout.session",
              metadata: { booking_id: row!.id, booking_ref: row!.booking_ref },
            },
          },
        }),
      );
      assert(result.status === 200, "expire webhook");
      const { data: after } = await admin
        .from("bookings")
        .select("status")
        .eq("id", row!.id)
        .maybeSingle();
      assert(after?.status === "expired", `status ${after?.status}`);
      const again = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Took freed slot",
        phone: fakePhone(),
      });
      assert(again.ok, again.ok ? "" : again.error);
    });

    await check("async failed frees the slot", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Async fail",
        phone: fakePhone(),
      });
      assert(created.ok, created.ok ? "" : created.error);
      const { data: row } = await admin
        .from("bookings")
        .select("id, stripe_checkout_session_id, booking_ref")
        .eq("booking_ref", created.bookingRef)
        .maybeSingle();
      await handleStripeEvent(
        JSON.stringify({
          id: `evt_${randomUUID()}`,
          object: "event",
          type: "checkout.session.async_payment_failed",
          data: {
            object: {
              id: row!.stripe_checkout_session_id,
              object: "checkout.session",
              metadata: { booking_id: row!.id, booking_ref: row!.booking_ref },
            },
          },
        }),
      );
      const { data: after } = await admin
        .from("bookings")
        .select("status, payment_failed_at")
        .eq("id", row!.id)
        .maybeSingle();
      assert(after?.status === "expired", `status ${after?.status}`);
      assert(after?.payment_failed_at, "payment_failed_at missing");
    });

    await check("LATE payment with the slot still free revives the booking", async () => {
      const slot = await firstSlot(shop!, deposit.id as string);
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: deposit.id as string,
        startsAt: slot,
        name: "Late free",
        phone: fakePhone(),
      });
      assert(created.ok, created.ok ? "" : created.error);
      const { data: row } = await admin
        .from("bookings")
        .select("id, stripe_checkout_session_id, booking_ref, deposit_pence_snapshot")
        .eq("booking_ref", created.bookingRef)
        .maybeSingle();
      await admin.from("bookings").update({ status: "expired", hold_expires_at: null }).eq("id", row!.id);
      await handleStripeEvent(
        paidEvent({
          id: row!.stripe_checkout_session_id as string,
          bookingId: row!.id as string,
          bookingRef: row!.booking_ref as string,
          amount: Number(row!.deposit_pence_snapshot),
          paymentIntent: `pi_late_free_${tag}`,
        }),
      );
      const { data: after } = await admin
        .from("bookings")
        .select("status, paid_pence")
        .eq("id", row!.id)
        .maybeSingle();
      assert(after?.status === "confirmed", `status ${after?.status}`);
    });

    await check("LATE payment with the slot taken triggers the refund path and cancels with the note", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const late = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Late taken",
        phone: fakePhone(),
        note: "Keep this buyer note",
      });
      assert(late.ok, late.ok ? "" : late.error);
      const { data: lateRow } = await admin
        .from("bookings")
        .select(
          "id, booking_ref, deposit_pence_snapshot, seller_transfer_pence, stripe_checkout_session_id",
        )
        .eq("booking_ref", late.bookingRef)
        .maybeSingle();
      await admin
        .from("bookings")
        .update({ status: "expired", hold_expires_at: null })
        .eq("id", lateRow!.id);
      const winner = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Took slot",
        phone: fakePhone(),
      });
      assert(winner.ok, winner.ok ? "" : winner.error);
      await admin
        .from("bookings")
        .update({ status: "confirmed", hold_expires_at: null, paid_pence: winner.dueNowPence })
        .eq("booking_ref", winner.bookingRef);

      const amount = Number(lateRow!.deposit_pence_snapshot);
      const transfer = Number(lateRow!.seller_transfer_pence ?? amount);
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        payment_method_types: ["card"],
        transfer_data: {
          destination: accountId.current!,
          amount: Math.max(0, transfer),
        },
      });
      assert(pi.status === "succeeded", `pi ${pi.status}`);
      await handleStripeEvent(
        paidEvent({
          id: lateRow!.stripe_checkout_session_id as string,
          bookingId: lateRow!.id as string,
          bookingRef: lateRow!.booking_ref as string,
          amount,
          paymentIntent: pi.id,
        }),
      );
      const { data: after } = await admin
        .from("bookings")
        .select("status, notes")
        .eq("id", lateRow!.id)
        .maybeSingle();
      assert(after?.status === "cancelled", `status ${after?.status}`);
      assert(
        typeof after?.notes === "string" && after.notes.startsWith("Keep this buyer note"),
        `buyer note lost: ${after?.notes}`,
      );
      assert(
        typeof after?.notes === "string" && after.notes.includes(AUTO_REFUND_NOTE),
        `notes ${after?.notes}`,
      );
      assert(
        after?.notes === `Keep this buyer note${SYSTEM_NOTE_SEPARATOR}${AUTO_REFUND_NOTE}`,
        `notes ${after?.notes}`,
      );
      const refunds = await stripe.refunds.list({ payment_intent: pi.id, limit: 5 });
      assert(refunds.data.length > 0, "no Stripe refund");
      const replay = await handleStripeEvent(
        paidEvent({
          id: lateRow!.stripe_checkout_session_id as string,
          bookingId: lateRow!.id as string,
          bookingRef: lateRow!.booking_ref as string,
          amount,
          paymentIntent: pi.id,
        }),
      );
      assert(replay.body.booking && (replay.body.booking as { action?: string }).action === "already_refunded", "late refund not idempotent");
      const { data: replayed } = await admin
        .from("bookings")
        .select("status, notes")
        .eq("id", lateRow!.id)
        .maybeSingle();
      assert(replayed?.notes === after?.notes, "idempotent replay changed notes");
    });

    await check("LATE refund records a missing transfer reversal on the booking and attention panel", async () => {
      const slot = await firstSlot(shop!, full.id as string);
      const late = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Late reversal",
        phone: fakePhone(),
        note: "Buyer asked for a window seat",
      });
      assert(late.ok, late.ok ? "" : late.error);
      const { data: lateRow } = await admin
        .from("bookings")
        .select(
          "id, booking_ref, deposit_pence_snapshot, seller_transfer_pence, stripe_checkout_session_id, notes",
        )
        .eq("booking_ref", late.bookingRef)
        .maybeSingle();
      assert(lateRow?.notes === "Buyer asked for a window seat", `start notes ${lateRow?.notes}`);
      await admin
        .from("bookings")
        .update({ status: "expired", hold_expires_at: null })
        .eq("id", lateRow!.id);
      const winner = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: full.id as string,
        startsAt: slot,
        name: "Took reversal slot",
        phone: fakePhone(),
      });
      assert(winner.ok, winner.ok ? "" : winner.error);
      await admin
        .from("bookings")
        .update({ status: "confirmed", hold_expires_at: null, paid_pence: winner.dueNowPence })
        .eq("booking_ref", winner.bookingRef);

      const amount = Number(lateRow!.deposit_pence_snapshot);
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        payment_method_types: ["card"],
      });
      assert(pi.status === "succeeded", `pi ${pi.status}`);
      const event = paidEvent({
        id: lateRow!.stripe_checkout_session_id as string,
        bookingId: lateRow!.id as string,
        bookingRef: lateRow!.booking_ref as string,
        amount,
        paymentIntent: pi.id,
      });
      await handleStripeEvent(event);
      const { data: after } = await admin
        .from("bookings")
        .select("status, notes")
        .eq("id", lateRow!.id)
        .maybeSingle();
      assert(after?.status === "cancelled", `status ${after?.status}`);
      assert(
        typeof after?.notes === "string" && after.notes.startsWith("Buyer asked for a window seat"),
        `buyer note lost: ${after?.notes}`,
      );
      assert(
        typeof after?.notes === "string" && after.notes.includes(REVERSAL_FAILED_NOTE),
        `reversal marker missing: ${after?.notes}`,
      );
      assert(
        typeof after?.notes === "string" && after.notes.includes(AUTO_REFUND_NOTE),
        `auto-refund marker missing: ${after?.notes}`,
      );
      const refunds = await stripe.refunds.list({ payment_intent: pi.id, limit: 5 });
      assert(refunds.data.length > 0, "no Stripe refund");
      const paymentsSrc = readFileSync(resolve(root, "src/lib/bookings/payments.ts"), "utf8");
      assert(paymentsSrc.includes("Sentry.captureMessage"), "operator alert missing");
      assert(
        paymentsSrc.includes("Booking late refund transfer reversal failed"),
        "operator alert text missing",
      );
      const attention = await fetchSellerAttention(admin, {
        id: shop!.businessId,
        stripe_connected_account_id: accountId.current,
        stripe_charges_enabled: true,
        stripe_transfers_capability_active: true,
      });
      const reversalItem = attention.find((item) => item.kind === "booking_transfer_reversal_failed");
      assert(Boolean(reversalItem && reversalItem.count >= 1), "attention panel missed reversal failure");
      await handleStripeEvent(event);
      const { data: replayed } = await admin
        .from("bookings")
        .select("notes")
        .eq("id", lateRow!.id)
        .maybeSingle();
      assert(replayed?.notes === after?.notes, "reversal failure replay changed notes");
    });

    await check("order webhooks still behave", async () => {
      const result = await handleStripeEvent(
        JSON.stringify({
          id: `evt_${randomUUID()}`,
          object: "event",
          type: "checkout.session.completed",
          data: {
            object: {
              id: `cs_order_${tag}`,
              object: "checkout.session",
              mode: "payment",
              payment_status: "paid",
              metadata: { order_id: randomUUID(), order_ref: "TF-TEST" },
            },
          },
        }),
      );
      assert(result.status === 200, "order webhook status");
      assert(result.body.handled === true || result.body.reason === "no_order_id" || result.body.ok, "order path broken");
      const bookingRouted = JSON.stringify(result.body).includes("booking");
      assert(!bookingRouted, "order event was routed as a booking");
    });

    await check("another shop's booking cannot be read through the confirmed page", async () => {
      const other = await loadConfirmedBooking({
        slug: shopB!.slug,
        sessionId: heldSessionId,
      });
      assert(other == null, "other shop read the booking");
      const own = await loadConfirmedBooking({
        slug: shop!.slug,
        sessionId: heldSessionId,
      });
      assert(own?.status === "confirmed", "own shop could not read booking");
      assert(!JSON.stringify(own).includes(heldBookingId), "internal id leaked");
    });

    await check("replace_provider_opening_hours is atomic (a bad row leaves the old week intact)", async () => {
      const saved = await replaceProviderHours(shop!.client, {
        businessId: shop!.businessId,
        providerId: shop!.providerId,
        intervals: [{ weekday: 0, opens: "09:00", closes: "17:00" }],
      });
      assert(saved.ok, saved.ok ? "" : saved.error);
      const before = await shop!.client
        .from("opening_hours")
        .select("weekday, opens, closes")
        .eq("provider_id", shop!.providerId)
        .order("weekday");
      const { error } = await shop!.client.rpc("replace_provider_opening_hours", {
        p_provider_id: shop!.providerId,
        p_rows: [{ weekday: 0, opens: "18:00", closes: "09:00" }],
      });
      assert(error, "bad hours row was accepted");
      const after = await shop!.client
        .from("opening_hours")
        .select("weekday, opens, closes")
        .eq("provider_id", shop!.providerId)
        .order("weekday");
      assert(JSON.stringify(before.data) === JSON.stringify(after.data), "old week was lost");
      const restored = await replaceProviderHours(shop!.client, {
        businessId: shop!.businessId,
        providerId: shop!.providerId,
        intervals: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          opens: "08:00",
          closes: "20:00",
        })),
      });
      assert(restored.ok, restored.ok ? "" : restored.error);
    });

    await check("rate limit blocks the 6th request/min", async () => {
      rateServer = spawn(
        process.execPath,
        [resolve(root, "node_modules/next/dist/bin/next"), "dev", "-p", RATE_PORT],
        {
          cwd: root,
          env: {
            ...process.env,
            TWILIO_DRY_RUN: "true",
            RATE_LIMIT_DISABLED: "false",
          },
          stdio: "ignore",
          windowsHide: true,
        },
      );
      let up = false;
      for (let i = 0; i < 90; i += 1) {
        up = await fetch(`${RATE_BASE}/login`).then((r) => r.ok || r.status === 307, () => false);
        if (up) break;
        await sleep(1000);
      }
      assert(up, "rate-limit server did not start");
      const slots = await freeSlots(shop!, deposit.id as string, 6);
      let lastStatus = 0;
      for (let i = 0; i < 6; i += 1) {
        const response = await fetch(`${RATE_BASE}/api/s/${shop!.slug}/book`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-forwarded-for": "203.0.113.59",
          },
          body: JSON.stringify({
            serviceId: deposit.id,
            startsAt: slots[i],
            name: "Rate",
            phone: fakePhone(),
          }),
        });
        lastStatus = response.status;
      }
      assert(lastStatus === 429, `6th status ${lastStatus}`);
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (rateServer?.pid) {
      spawn("taskkill", ["/pid", String(rateServer.pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    try {
      if (shop) await deleteShop(shop, accountId.current);
      if (shopB) await deleteShop(shopB, null);
    } catch (err) {
      results.push(false);
      console.error(`FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    }
    const { data: leftover } = await admin
      .from("businesses")
      .select("slug")
      .like("slug", `zz-test-bookpay-${tag}%`);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  cleanup leftover shop");
    }
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
