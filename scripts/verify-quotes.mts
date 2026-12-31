/**
 * Step 59e — quotes that become bookings after accept.
 * Throwaway ZZ-TEST-QUOTE-* only. Never writes herbal-tisane-shop.
 * Read-only borrow of the pilot Connect account id. Stripe TEST only.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Sender stubbed.
 *
 *   npx --yes tsx scripts/verify-quotes.mts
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
process.env.RATE_LIMIT_DISABLED = "false";

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { quoteAmountDueNowPence, quoteTotalPence } = await import("../src/lib/quotes/amount-due.ts");
const { formatGbpPence } = await import("../src/lib/money/gbp.ts");
const { refundLine } = await import("../src/lib/bookings/cancellation.ts");
const { buyerCancelWarning } = await import("../src/lib/bookings/policy-copy.ts");
const {
  quoteAccessToken,
  quoteAccessTokenMatches,
  hasQuoteAccess,
} = await import("../src/lib/quotes/quote-token.ts");
const { bookingManageToken } = await import("../src/lib/bookings/manage-token.ts");
const { tokenFailuresBlocked } = await import("../src/lib/rate-limit/index.ts");
const { saveQuoteDraft, reviseQuote } = await import("../src/lib/quotes/seller-quotes.ts");
const { sendQuoteWhatsApp, renderQuoteSent, quoteWhatsAppWouldSend } = await import(
  "../src/lib/quotes/messages.ts"
);
const { acceptQuote, declineQuote } = await import("../src/lib/quotes/buyer-actions.ts");
const { loadPublicQuoteView } = await import("../src/lib/quotes/access.ts");
const { loadPublicBookingShop } = await import("../src/lib/bookings/public-shop.ts");
const { createBuyerBooking } = await import("../src/lib/bookings/create-booking.ts");
const { listPublicSlots } = await import("../src/lib/bookings/public-slots.ts");
const { cancelBooking } = await import("../src/lib/bookings/cancel-booking.ts");
const { ensureDefaultProvider } = await import("../src/lib/bookings/default-provider.ts");
const { handleStripeEvent } = await import("../src/lib/webhooks/handlers/stripe.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { getTemplateDefinition } = await import("../src/lib/channels/templates/registry.ts");
const { fetchSellerAttention } = await import("../src/lib/dashboard/seller-attention.ts");

const admin = createAdminClient();
const stripe = new Stripe(stripeKey);
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-QUOTE-${tag}`;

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
  return `+44770098${String(phoneSeq).padStart(4, "0")}`;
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

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-quote-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG || slug.startsWith("herbal")) throw new Error("refusing pilot");
  const email = `zz-quote-${tag}-${suffix}@example.com`;
  const password = `ZzQuote-${tag}!aA1`;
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
      seller_whatsapp_phone_e164: fakePhone(),
      feature_flags: { bookings: true },
      timezone: "Europe/London",
      booking_min_notice_minutes: 0,
      booking_max_advance_days: 30,
      booking_slot_step_minutes: 15,
      booking_free_cancel_hours: 24,
      quote_valid_days: 14,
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
  const { data: quotes } = await admin.from("quotes").select("id").eq("business_id", shop.businessId);
  for (const row of quotes ?? []) {
    await admin.from("quote_lines").delete().eq("quote_id", row.id);
  }
  await admin.from("quotes").delete().eq("business_id", shop.businessId);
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

async function addPublicService(shop: Shop) {
  const { data, error } = await admin
    .from("services")
    .insert({
      business_id: shop.businessId,
      name: "Call out",
      duration_minutes: 30,
      buffer_minutes: 0,
      price_pence: 4000,
      payment_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 30,
      active: true,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

function draft(phone: string, extra?: Partial<{ depositType: "none" | "fixed" | "percent"; depositValue: number; lang: "en" | "fr"; title: string }>) {
  return {
    buyerName: "Quote buyer",
    buyerPhone: phone,
    buyerLang: extra?.lang ?? "en",
    title: extra?.title ?? "Kitchen tap",
    notes: "Bring a washer",
    durationMinutes: 60,
    depositType: extra?.depositType ?? "percent",
    depositValue: extra?.depositValue ?? 30,
    validDays: 14,
    lines: [
      { description: "Labour", quantity: 2, unitPricePence: 4000 },
      { description: "Parts", quantity: 1, unitPricePence: 1500 },
      { description: "Call out", quantity: 1, unitPricePence: 500 },
    ],
  };
}

async function makeSentQuote(
  shop: Shop,
  phone: string,
  extra?: Parameters<typeof draft>[1],
) {
  const saved = await saveQuoteDraft({
    supabase: shop.client,
    admin,
    businessId: shop.businessId,
    draft: draft(phone, extra),
  });
  assert(saved.ok, saved.ok ? "" : saved.error);
  await admin
    .from("customers")
    .update({ last_customer_message_at: new Date().toISOString() })
    .eq("business_id", shop.businessId)
    .eq("phone_e164", phone);
  const sent = await sendQuoteWhatsApp(saved.quoteId, { send: stubSend([]) });
  assert(sent.ok, sent.reason);
  const { data } = await admin
    .from("quotes")
    .select("id, quote_ref, status, total_pence, service_id")
    .eq("id", saved.quoteId)
    .single();
  return { quoteId: saved.quoteId, quoteRef: data!.quote_ref as string, token: quoteAccessToken(shop.slug, data!.quote_ref as string), row: data! };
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

async function main() {
  let shop: Shop | null = null;
  let other: Shop | null = null;
  let connectAccountId: string | null = null;
  try {
    await check("quote totals and deposit cases stay within the total", async () => {
      assert(quoteTotalPence([{ quantity: 2, unitPricePence: 4000 }, { quantity: 1, unitPricePence: 1500 }]) === 9500, "total");
      assert(quoteAmountDueNowPence({ totalPence: 10000, depositType: "none", depositValue: 0 }) === 0, "none");
      assert(quoteAmountDueNowPence({ totalPence: 10000, depositType: "percent", depositValue: 30 }) === 3000, "30%");
      assert(quoteAmountDueNowPence({ totalPence: 333, depositType: "percent", depositValue: 30 }) === 100, "round half up");
      assert(quoteAmountDueNowPence({ totalPence: 1000, depositType: "fixed", depositValue: 250 }) === 250, "fixed");
      assert(quoteAmountDueNowPence({ totalPence: 1000, depositType: "fixed", depositValue: 5000 }) === 1000, "fixed clamp");
      assert(quoteAmountDueNowPence({ totalPence: 0, depositType: "percent", depositValue: 30 }) === 0, "zero total");
    });

    await check("French money never prints £GB", async () => {
      assert(formatGbpPence(1200, "en") === "£12.00", formatGbpPence(1200, "en"));
      assert(formatGbpPence(1200, "fr") === "12,00 £", formatGbpPence(1200, "fr"));
      assert(!formatGbpPence(1200, "fr").includes("£GB"), "helper £GB");
      assert(refundLine(1200, "fr") === "Remboursement : 12,00 £", refundLine(1200, "fr"));
      assert(!refundLine(1200, "fr").includes("£GB"), "refund £GB");
      const warning = buyerCancelWarning({ refundPence: 0, paidPence: 1200, freeCancelHours: 0, lang: "fr" });
      assert(warning.includes("12,00 £"), warning);
      assert(!warning.includes("£GB"), warning);
    });

    await check("quote_sent renders every variable in EN and FR", async () => {
      const def = getTemplateDefinition("quote_sent");
      assert(def, "missing template");
      assert(def!.variables.length === 4, `vars ${def!.variables.length}`);
      const link = "https://jelillow.com/s/adas-salon/quote?ref=QT-ABCDEF12&t=abc";
      const en = renderQuoteSent({ lang: "en", shopName: "Ada's Salon", title: "Kitchen tap", totalPence: 12000, link });
      const fr = renderQuoteSent({ lang: "fr", shopName: "Ada's Salon", title: "Kitchen tap", totalPence: 12000, link });
      for (const value of ["Ada's Salon", "Kitchen tap", "£120.00", link]) {
        assert(en.body.includes(value), `en missing ${value}: ${en.body}`);
      }
      for (const value of ["Ada's Salon", "Kitchen tap", "120,00 £", link]) {
        assert(fr.body.includes(value), `fr missing ${value}: ${fr.body}`);
      }
      assert(!fr.body.includes("£GB"), fr.body);
      assert(!en.body.includes("{{"), en.body);
      assert(!fr.body.includes("{{"), fr.body);
    });

    shop = await createShop("a");
    other = await createShop("b");
    const publicServiceId = await addPublicService(shop);
    await addPublicService(other);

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
    for (const row of [shop, other]) {
      const { error } = await admin
        .from("businesses")
        .update({
          stripe_connected_account_id: connectAccountId,
          stripe_charges_enabled: true,
          stripe_transfers_capability_active: true,
        })
        .eq("id", row.businessId);
      if (error) throw error;
    }

    await check("quote token is purpose-bound and a booking-manage token does not work", async () => {
      const ref = "QT-ABCDEF12";
      const token = quoteAccessToken(shop!.slug, ref);
      assert(token.length === 64, `len ${token.length}`);
      assert(quoteAccessTokenMatches(shop!.slug, ref, token), "own token");
      assert(!quoteAccessTokenMatches(shop!.slug, "QT-FFFFFFFF", token), "wrong quote");
      assert(!quoteAccessTokenMatches(shop!.slug, ref, token.slice(0, 63) + "0"), "tampered");
      const manage = bookingManageToken(shop!.slug, "BK-ABCDEF12");
      assert(!quoteAccessTokenMatches(shop!.slug, ref, manage), "booking-manage token accepted");
      const denied = await hasQuoteAccess({ slug: shop!.slug, quoteRef: ref, token: manage });
      assert(!denied, "manage token granted quote access");
    });

    await check("bad quote tokens are rate limited", async () => {
      const quoteRef = "QT-BADT0K1";
      for (let i = 0; i < 5; i += 1) {
        await hasQuoteAccess({ slug: shop!.slug, quoteRef, token: "deadbeef" });
      }
      const blocked = await tokenFailuresBlocked(quoteRef);
      assert(!blocked.allowed, "bad tokens not limited");
    });

    await check("RLS: owner sees own quotes, another shop and anon cannot", async () => {
      const phone = fakePhone();
      const saved = await saveQuoteDraft({
        supabase: shop!.client,
        admin,
        businessId: shop!.businessId,
        draft: draft(phone),
      });
      assert(saved.ok, saved.ok ? "" : saved.error);
      const own = await shop!.client.from("quotes").select("id").eq("id", saved.quoteId);
      assert((own.data ?? []).length === 1, "owner cannot read own quote");
      const stolen = await other!.client.from("quotes").select("id").eq("id", saved.quoteId);
      assert((stolen.data ?? []).length === 0, "other shop read quote");
      const anon = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { autoRefreshToken: false, persistSession: false } },
      );
      const anonRead = await anon.from("quotes").select("id").eq("id", saved.quoteId);
      assert((anonRead.data ?? []).length === 0, "anon read quote");
      const lineRead = await anon.from("quote_lines").select("id").eq("quote_id", saved.quoteId);
      assert((lineRead.data ?? []).length === 0, "anon read lines");
    });

    await check("hidden quote service never appears in public lists or booking page data", async () => {
      const sent = await makeSentQuote(shop!, fakePhone());
      const accepted = await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(accepted.ok, accepted.ok ? "" : accepted.error);
      const pub = await loadPublicBookingShop(shop!.slug);
      assert(pub, "shop missing");
      assert(!pub!.services.some((row) => row.name === "Kitchen tap"), "hidden service listed");
      const slots = await listPublicSlots({ slug: shop!.slug, serviceId: sent.row.service_id ?? "missing" });
      const { data: hidden } = await admin.from("quotes").select("service_id").eq("id", sent.quoteId).single();
      const hiddenSlots = await listPublicSlots({ slug: shop!.slug, serviceId: hidden!.service_id as string });
      assert(!hiddenSlots.ok, "hidden service slots listed publicly");
      void slots;
      void publicServiceId;
    });

    await check("double-tap accept creates exactly one hidden service", async () => {
      const sent = await makeSentQuote(shop!, fakePhone(), { title: "Boiler swap" });
      const [a, b] = await Promise.all([
        acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token }),
        acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token }),
      ]);
      assert(a.ok && b.ok, "accept failed");
      const { data: services } = await admin
        .from("services")
        .select("id")
        .eq("quote_id", sent.quoteId);
      assert((services ?? []).length === 1, `services ${(services ?? []).length}`);
    });

    await check("quote deposit booking confirms and marks the quote booked", async () => {
      const phone = fakePhone();
      const sent = await makeSentQuote(shop!, phone);
      const accepted = await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(accepted.ok, accepted.ok ? "" : accepted.error);
      const { data: quote } = await admin.from("quotes").select("service_id, total_pence").eq("id", sent.quoteId).single();
      const listed = await listPublicSlots({
        slug: shop!.slug,
        serviceId: "",
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(listed.ok, listed.ok ? "" : listed.error);
      const slot = listed.days[0]?.slots[0];
      assert(slot, "no slot");
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: quote!.service_id as string,
        startsAt: slot,
        name: "Quote buyer",
        phone,
        lang: "en",
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(created.ok, created.ok ? "" : created.error);
      assert(!created.confirmed, "deposit quote confirmed without pay");
      const { data: booking } = await admin
        .from("bookings")
        .select("id, booking_ref, deposit_pence_snapshot, seller_transfer_pence, stripe_checkout_session_id, quote_id")
        .eq("booking_ref", created.bookingRef)
        .single();
      assert(booking?.quote_id === sent.quoteId, "booking missing quote_id");
      assert(Number(booking!.deposit_pence_snapshot) === 3000, `due ${booking!.deposit_pence_snapshot}`);
      const amount = Number(booking!.deposit_pence_snapshot);
      const transfer = Number(booking!.seller_transfer_pence ?? amount);
      const pi = await stripe.paymentIntents.create({
        amount,
        currency: "gbp",
        payment_method: "pm_card_visa",
        confirm: true,
        payment_method_types: ["card"],
        transfer_data: { destination: connectAccountId!, amount: Math.max(0, transfer) },
      });
      await handleStripeEvent(
        paidEvent({
          id: booking!.stripe_checkout_session_id as string,
          bookingId: booking!.id as string,
          bookingRef: booking!.booking_ref as string,
          amount,
          paymentIntent: pi.id,
        }),
      );
      const { data: after } = await admin
        .from("quotes")
        .select("status, booking_id, accepted_at")
        .eq("id", sent.quoteId)
        .single();
      assert(after?.status === "booked", `status ${after?.status}`);
      assert(after?.booking_id === booking!.id, "booking_id missing");
    });

    await check("deposit none confirms instantly", async () => {
      const phone = fakePhone();
      const sent = await makeSentQuote(shop!, phone, { depositType: "none", depositValue: 0, title: "Free inspect" });
      await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      const listed = await listPublicSlots({
        slug: shop!.slug,
        serviceId: "",
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(listed.ok, listed.ok ? "" : listed.error);
      const slot = listed.days[0]?.slots.find(Boolean);
      assert(slot, "no slot");
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: "",
        startsAt: slot,
        name: "Quote buyer",
        phone,
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(created.ok && created.confirmed, created.ok ? "not confirmed" : created.error);
      const { data: after } = await admin.from("quotes").select("status, booking_id").eq("id", sent.quoteId).single();
      assert(after?.status === "booked", `status ${after?.status}`);
      assert(after?.booking_id, "no booking_id");
    });

    await check("taken slot returns 409 and the quote stays sent", async () => {
      const phone = fakePhone();
      const sent = await makeSentQuote(shop!, phone, { title: "Taken slot job" });
      await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      const listed = await listPublicSlots({
        slug: shop!.slug,
        serviceId: publicServiceId,
      });
      assert(listed.ok, listed.ok ? "" : listed.error);
      const slot = listed.days[0]?.slots[0];
      assert(slot, "no slot");
      const blocker = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: publicServiceId,
        startsAt: slot,
        name: "Blocker",
        phone: fakePhone(),
      });
      assert(blocker.ok, blocker.ok ? "" : blocker.error);
      const clash = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: "",
        startsAt: slot,
        name: "Quote buyer",
        phone,
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(!clash.ok && clash.status === 409, clash.ok ? "booked taken slot" : `${clash.status} ${clash.error}`);
      const { data: after } = await admin.from("quotes").select("status").eq("id", sent.quoteId).single();
      assert(after?.status === "sent", `status ${after?.status}`);
    });

    await check("expired quote cannot be accepted and is flipped lazily", async () => {
      const sent = await makeSentQuote(shop!, fakePhone(), { title: "Expired job" });
      await admin
        .from("quotes")
        .update({ valid_until: new Date(Date.now() - 60_000).toISOString() })
        .eq("id", sent.quoteId);
      const accepted = await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(!accepted.ok, "expired quote accepted");
      const { data: after } = await admin.from("quotes").select("status").eq("id", sent.quoteId).single();
      assert(after?.status === "expired", `status ${after?.status}`);
    });

    await check("revise voids the old quote and the new version works", async () => {
      const sent = await makeSentQuote(shop!, fakePhone(), { title: "Revise me" });
      const revised = await reviseQuote({
        supabase: shop!.client,
        admin,
        businessId: shop!.businessId,
        quoteId: sent.quoteId,
      });
      assert(revised.ok, revised.ok ? "" : revised.error);
      const { data: old } = await admin.from("quotes").select("status").eq("id", sent.quoteId).single();
      assert(old?.status === "void", `old ${old?.status}`);
      const oldView = await loadPublicQuoteView({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(oldView?.replaced, "old link not replaced");
      await admin
        .from("customers")
        .update({ last_customer_message_at: new Date().toISOString() })
        .eq("business_id", shop!.businessId);
      const resent = await sendQuoteWhatsApp(revised.quoteId, { send: stubSend([]) });
      assert(resent.ok, resent.reason);
      const { data: next } = await admin.from("quotes").select("quote_ref, status, version").eq("id", revised.quoteId).single();
      assert(next?.status === "sent", `new ${next?.status}`);
      assert(Number(next?.version) === 2, `version ${next?.version}`);
      const newToken = quoteAccessToken(shop!.slug, next!.quote_ref as string);
      const view = await loadPublicQuoteView({
        slug: shop!.slug,
        quoteRef: next!.quote_ref as string,
        token: newToken,
      });
      assert(view?.status === "sent", "new quote not viewable");
      const oldAgain = await loadPublicQuoteView({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(oldAgain?.replacementPath?.includes(next!.quote_ref as string), "old link missing new quote");
    });

    await check("declined quote cannot be accepted and shows in seller attention", async () => {
      const sent = await makeSentQuote(shop!, fakePhone(), { title: "Decline me" });
      const declined = await declineQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(declined.ok, declined.ok ? "" : declined.error);
      const accepted = await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      assert(!accepted.ok, "declined quote accepted");
      const attention = await fetchSellerAttention(admin, {
        id: shop!.businessId,
        stripe_connected_account_id: connectAccountId,
        stripe_charges_enabled: true,
        stripe_transfers_capability_active: true,
      });
      assert(attention.some((item) => item.kind === "quote_declined"), "attention missing decline");
    });

    await check("concurrent booking of one quote creates one booking", async () => {
      const phone = fakePhone();
      const sent = await makeSentQuote(shop!, phone, { depositType: "none", depositValue: 0, title: "Race job" });
      await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      const listed = await listPublicSlots({
        slug: shop!.slug,
        serviceId: "",
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(listed.ok, listed.ok ? "" : listed.error);
      const slots = listed.days.flatMap((day) => day.slots);
      assert(slots.length >= 2, "need two slots");
      const [a, b] = await Promise.all([
        createBuyerBooking({
          slug: shop!.slug,
          serviceId: "",
          startsAt: slots[0]!,
          name: "Quote buyer",
          phone,
          quoteRef: sent.quoteRef,
          quoteToken: sent.token,
        }),
        createBuyerBooking({
          slug: shop!.slug,
          serviceId: "",
          startsAt: slots[1]!,
          name: "Quote buyer",
          phone,
          quoteRef: sent.quoteRef,
          quoteToken: sent.token,
        }),
      ]);
      const { data: rows } = await admin
        .from("bookings")
        .select("id, status")
        .eq("quote_id", sent.quoteId)
        .in("status", ["pending_payment", "confirmed"]);
      assert((rows ?? []).length === 1, `open bookings ${(rows ?? []).length} a=${a.ok} b=${b.ok}`);
    });

    await check("cancelling the booking marks the quote cancelled", async () => {
      const phone = fakePhone();
      const sent = await makeSentQuote(shop!, phone, { depositType: "none", depositValue: 0, title: "Cancel job" });
      await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      const listed = await listPublicSlots({
        slug: shop!.slug,
        serviceId: "",
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      const slot = listed.ok ? listed.days[0]?.slots[0] : null;
      assert(slot, "no slot");
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: "",
        startsAt: slot,
        name: "Quote buyer",
        phone,
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(created.ok, created.ok ? "" : created.error);
      const { data: booking } = await admin.from("bookings").select("id").eq("booking_ref", created.bookingRef).single();
      const cancelled = await cancelBooking({
        bookingId: booking!.id as string,
        cancelledBy: "buyer",
        send: stubSend([]),
      });
      assert(cancelled.ok, cancelled.reason);
      const { data: after } = await admin.from("quotes").select("status").eq("id", sent.quoteId).single();
      assert(after?.status === "cancelled", `status ${after?.status}`);
    });

    await check("a quote token cannot book a different service", async () => {
      const sent = await makeSentQuote(shop!, fakePhone(), { title: "Locked service" });
      await acceptQuote({ slug: shop!.slug, quoteRef: sent.quoteRef, token: sent.token });
      const listed = await listPublicSlots({ slug: shop!.slug, serviceId: publicServiceId });
      const slot = listed.ok ? listed.days[0]?.slots[0] : null;
      assert(slot, "no slot");
      const created = await createBuyerBooking({
        slug: shop!.slug,
        serviceId: publicServiceId,
        startsAt: slot,
        name: "Quote buyer",
        phone: fakePhone(),
        quoteRef: sent.quoteRef,
        quoteToken: sent.token,
      });
      assert(!created.ok && created.status === 403, created.ok ? "booked other service" : `${created.status}`);
    });

    await check("unapproved template does not send and the quote shows not delivered", async () => {
      const phone = fakePhone();
      const saved = await saveQuoteDraft({
        supabase: shop!.client,
        admin,
        businessId: shop!.businessId,
        draft: draft(phone, { title: "No WhatsApp" }),
      });
      assert(saved.ok, saved.ok ? "" : saved.error);
      await admin
        .from("customers")
        .update({ last_customer_message_at: null })
        .eq("business_id", shop!.businessId)
        .eq("phone_e164", phone);
      const log: SendLog[] = [];
      const sent = await sendQuoteWhatsApp(saved.quoteId, { send: stubSend(log) });
      assert(sent.ok, sent.reason);
      assert(!sent.sent, "sent without approved template");
      assert(sent.notDelivered, "missing not delivered");
      assert(log.length === 0, "stub called");
      const would = await quoteWhatsAppWouldSend({
        supabase: admin,
        businessId: shop!.businessId,
        phone,
        language: "en",
      });
      assert(!would, "would send");
      const { data: row } = await admin.from("quotes").select("status").eq("id", saved.quoteId).single();
      assert(row?.status === "sent", "quote not marked sent");
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    try {
      if (shop) await deleteShop(shop);
      if (other) await deleteShop(other);
    } catch (err) {
      results.push(false);
      console.error(`FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    }
    const { data: leftover } = await admin.from("businesses").select("slug").like("slug", `zz-test-quote-${tag}%`);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  cleanup leftover shop");
    }
    const { data: leftoverUsers } = await admin.auth.admin.listUsers({ perPage: 200 });
    const stray = (leftoverUsers?.users ?? []).filter((user) => (user.email ?? "").includes(`zz-quote-${tag}`));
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
