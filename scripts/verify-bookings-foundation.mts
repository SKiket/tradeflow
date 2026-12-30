/**
 * Step 59a — bookings foundation.
 * Throwaway ZZ-TEST-BOOK-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 * DB cases skip until 20261230210000_bookings_foundation.sql is applied.
 *
 *   npx --yes tsx scripts/verify-bookings-foundation.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const MIGRATION = "supabase/migrations/20261230210000_bookings_foundation.sql";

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

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { amountDueNowPence } = await import("../src/lib/bookings/payment-due.ts");
const { ensureDefaultProvider } = await import("../src/lib/bookings/default-provider.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const results: boolean[] = [];
let skipped = 0;

const DB_CASES = [
  "overlapping pending_payment bookings for the same provider are rejected",
  "overlapping confirmed bookings for the same provider are rejected",
  "the same time for a different provider is accepted",
  "a cancelled booking frees the slot",
  "an expired booking frees the slot",
  "back-to-back bookings are allowed",
  "invalid duration, deposit and hours rows are rejected",
  "overlapping opening hours for the same weekday are rejected",
  "another shop seller cannot read or write this shop services or bookings",
  "anon reads nothing from services or bookings",
  "a newly created shop gets a default provider",
];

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
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function skip(name: string, reason: string) {
  skipped += 1;
  console.warn(`SKIP  ${name} — ${reason}`);
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

let phoneSeq = 0;
function fakePhone() {
  phoneSeq += 1;
  return `+44770094${String(phoneSeq).padStart(4, "0")}`;
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  client: SupabaseClient;
};

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-book-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG || slug.startsWith("herbal")) throw new Error("refusing pilot");
  const email = `zz-book-${tag}-${suffix}@example.com`;
  const password = `ZzBook-${tag}!aA1`;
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
      name: `ZZ-TEST-BOOK-${tag}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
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
  return {
    userId: created.user.id,
    email,
    password,
    businessId: business.id as string,
    slug: business.slug as string,
    client,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  await admin.from("bookings").delete().eq("business_id", shop.businessId);
  await admin.from("time_off").delete().eq("business_id", shop.businessId);
  await admin.from("opening_hours").delete().eq("business_id", shop.businessId);
  await admin.from("services").delete().eq("business_id", shop.businessId);
  await admin.from("providers").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function insertService(businessId: string) {
  const { data, error } = await admin
    .from("services")
    .insert({
      business_id: businessId,
      name: "Cut",
      duration_minutes: 60,
      buffer_minutes: 0,
      price_pence: 2500,
      payment_mode: "deposit",
      deposit_type: "percent",
      deposit_value: 30,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function insertBooking(opts: {
  businessId: string;
  providerId: string;
  serviceId: string;
  startsAt: string;
  endsAt: string;
  status?: string;
}) {
  return admin
    .from("bookings")
    .insert({
      business_id: opts.businessId,
      provider_id: opts.providerId,
      service_id: opts.serviceId,
      starts_at: opts.startsAt,
      ends_at: opts.endsAt,
      status: opts.status ?? "pending_payment",
      price_pence_snapshot: 2500,
      payment_mode_snapshot: "deposit",
      deposit_pence_snapshot: 750,
      booking_ref: `BK-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    })
    .select("id")
    .single();
}

async function main() {
  const shops: Shop[] = [];
  try {
    await check("full mode charges the full price", () => {
      assert(
        amountDueNowPence({
          pricePence: 2500,
          paymentMode: "full",
          depositType: "percent",
          depositValue: 30,
        }) === 2500,
        "full",
      );
    });

    await check("fixed deposit uses the pence amount", () => {
      assert(
        amountDueNowPence({
          pricePence: 2500,
          paymentMode: "deposit",
          depositType: "fixed",
          depositValue: 500,
        }) === 500,
        "fixed",
      );
    });

    await check("percent deposit uses whole percent of the price", () => {
      assert(
        amountDueNowPence({
          pricePence: 2500,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 30,
        }) === 750,
        "percent",
      );
    });

    await check("override full charges the full price on a deposit service", () => {
      assert(
        amountDueNowPence({
          pricePence: 2500,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 30,
          customerOverride: "full",
        }) === 2500,
        "override full",
      );
    });

    await check("override deposit on a full service uses the 30% default", () => {
      assert(
        amountDueNowPence({
          pricePence: 2500,
          paymentMode: "full",
          depositType: "fixed",
          depositValue: 500,
          customerOverride: "deposit",
        }) === 750,
        "override deposit default",
      );
    });

    await check("price 0 is due 0", () => {
      assert(
        amountDueNowPence({
          pricePence: 0,
          paymentMode: "full",
          depositType: "fixed",
          depositValue: 0,
        }) === 0,
        "free",
      );
    });

    await check("deposit larger than price is capped at the price", () => {
      assert(
        amountDueNowPence({
          pricePence: 400,
          paymentMode: "deposit",
          depositType: "fixed",
          depositValue: 900,
        }) === 400,
        "cap",
      );
    });

    await check("percent rounding half up to whole pence", () => {
      assert(
        amountDueNowPence({
          pricePence: 10,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 15,
        }) === 2,
        "1.5 -> 2",
      );
    });

    await check("tiny price still takes at least 1p when price > 0", () => {
      assert(
        amountDueNowPence({
          pricePence: 1,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 30,
        }) === 1,
        "tiny",
      );
    });

    await check("no override follows deposit mode", () => {
      assert(
        amountDueNowPence({
          pricePence: 1999,
          paymentMode: "deposit",
          depositType: "percent",
          depositValue: 25,
        }) === 500,
        "1999 * 25% = 499.75 -> 500",
      );
    });

    await check("override deposit on a deposit service uses service settings", () => {
      assert(
        amountDueNowPence({
          pricePence: 2000,
          paymentMode: "deposit",
          depositType: "fixed",
          depositValue: 300,
          customerOverride: "deposit",
        }) === 300,
        "override deposit settings",
      );
    });

    await check("full price of 1p stays 1p", () => {
      assert(
        amountDueNowPence({
          pricePence: 1,
          paymentMode: "full",
          depositType: "percent",
          depositValue: 30,
        }) === 1,
        "full tiny",
      );
    });

    const probe = await admin.from("providers").select("id").limit(1);
    const ready = !probe.error;
    if (probe.error && !/providers|schema cache|does not exist/i.test(probe.error.message)) {
      throw probe.error;
    }
    if (!ready) {
      for (const name of DB_CASES) skip(name, `${MIGRATION} not applied`);
      return;
    }

    const shopA = await createShop("a");
    shops.push(shopA);
    const shopB = await createShop("b");
    shops.push(shopB);

    const providerA = await ensureDefaultProvider(admin, shopA.businessId);
    if ("error" in providerA) throw new Error(providerA.error);
    const providerA2Insert = await admin
      .from("providers")
      .insert({
        business_id: shopA.businessId,
        name: "Chair 2",
        active: true,
        sort_order: 1,
      })
      .select("id")
      .single();
    if (providerA2Insert.error) throw providerA2Insert.error;
    const providerB = await ensureDefaultProvider(admin, shopB.businessId);
    if ("error" in providerB) throw new Error(providerB.error);
    const serviceA = await insertService(shopA.businessId);
    await insertService(shopB.businessId);

    const start = "2026-07-01T09:00:00.000Z";
    const end = "2026-07-01T10:00:00.000Z";
    const laterStart = "2026-07-01T10:00:00.000Z";
    const laterEnd = "2026-07-01T11:00:00.000Z";

    await check(DB_CASES[0], async () => {
      const first = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: start,
        endsAt: end,
        status: "pending_payment",
      });
      if (first.error) throw first.error;
      const second = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-01T09:30:00.000Z",
        endsAt: "2026-07-01T10:30:00.000Z",
        status: "pending_payment",
      });
      assert(second.error, "overlap should be rejected");
    });

    await check(DB_CASES[1], async () => {
      const first = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-02T09:00:00.000Z",
        endsAt: "2026-07-02T10:00:00.000Z",
        status: "confirmed",
      });
      if (first.error) throw first.error;
      const second = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-02T09:15:00.000Z",
        endsAt: "2026-07-02T10:15:00.000Z",
        status: "confirmed",
      });
      assert(second.error, "confirmed overlap should be rejected");
    });

    await check(DB_CASES[2], async () => {
      const other = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA2Insert.data.id as string,
        serviceId: serviceA,
        startsAt: start,
        endsAt: end,
        status: "confirmed",
      });
      if (other.error) throw other.error;
    });

    await check(DB_CASES[3], async () => {
      const first = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-03T09:00:00.000Z",
        endsAt: "2026-07-03T10:00:00.000Z",
        status: "cancelled",
      });
      if (first.error) throw first.error;
      const second = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-03T09:00:00.000Z",
        endsAt: "2026-07-03T10:00:00.000Z",
        status: "confirmed",
      });
      if (second.error) throw second.error;
    });

    await check(DB_CASES[4], async () => {
      const first = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-04T09:00:00.000Z",
        endsAt: "2026-07-04T10:00:00.000Z",
        status: "expired",
      });
      if (first.error) throw first.error;
      const second = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: "2026-07-04T09:00:00.000Z",
        endsAt: "2026-07-04T10:00:00.000Z",
        status: "pending_payment",
      });
      if (second.error) throw second.error;
    });

    await check(DB_CASES[5], async () => {
      const first = await insertBooking({
        businessId: shopA.businessId,
        providerId: providerA.id,
        serviceId: serviceA,
        startsAt: laterStart,
        endsAt: laterEnd,
        status: "confirmed",
      });
      if (first.error) throw first.error;
    });

    await check(DB_CASES[6], async () => {
      const badDuration = await admin.from("services").insert({
        business_id: shopA.businessId,
        name: "Too short",
        duration_minutes: 4,
        price_pence: 1000,
        payment_mode: "full",
        deposit_type: "percent",
        deposit_value: 30,
      });
      assert(badDuration.error, "duration 4 should fail");
      const badDeposit = await admin.from("services").insert({
        business_id: shopA.businessId,
        name: "Free deposit",
        duration_minutes: 30,
        price_pence: 0,
        payment_mode: "deposit",
        deposit_type: "percent",
        deposit_value: 30,
      });
      assert(badDeposit.error, "free deposit should fail");
      const badHours = await admin.from("opening_hours").insert({
        business_id: shopA.businessId,
        provider_id: providerA.id,
        weekday: 0,
        opens: "17:00",
        closes: "09:00",
      });
      assert(badHours.error, "closes before opens should fail");
    });

    await check(DB_CASES[7], async () => {
      const first = await admin.from("opening_hours").insert({
        business_id: shopA.businessId,
        provider_id: providerA.id,
        weekday: 0,
        opens: "09:00",
        closes: "12:00",
      });
      if (first.error) throw first.error;
      const overlap = await admin.from("opening_hours").insert({
        business_id: shopA.businessId,
        provider_id: providerA.id,
        weekday: 0,
        opens: "11:00",
        closes: "13:00",
      });
      assert(overlap.error, "overlapping hours should fail");
      const split = await admin.from("opening_hours").insert({
        business_id: shopA.businessId,
        provider_id: providerA.id,
        weekday: 0,
        opens: "12:00",
        closes: "17:00",
      });
      if (split.error) throw split.error;
    });

    await check(DB_CASES[8], async () => {
      const read = await shopB.client.from("services").select("id").eq("business_id", shopA.businessId);
      assert(!read.error, read.error?.message ?? "read error");
      assert((read.data ?? []).length === 0, "shop B read shop A services");
      const bookings = await shopB.client.from("bookings").select("id").eq("business_id", shopA.businessId);
      assert((bookings.data ?? []).length === 0, "shop B read shop A bookings");
      const write = await shopB.client.from("services").insert({
        business_id: shopA.businessId,
        name: "Hijack",
        duration_minutes: 30,
        price_pence: 1000,
        payment_mode: "full",
        deposit_type: "percent",
        deposit_value: 30,
      });
      assert(write.error, "shop B wrote shop A service");
    });

    await check(DB_CASES[9], async () => {
      const anon = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { autoRefreshToken: false, persistSession: false } },
      );
      const services = await anon.from("services").select("id").eq("business_id", shopA.businessId);
      const bookings = await anon.from("bookings").select("id").eq("business_id", shopA.businessId);
      assert((services.data ?? []).length === 0, "anon read services");
      assert((bookings.data ?? []).length === 0, "anon read bookings");
    });

    await check(DB_CASES[10], async () => {
      const shopC = await createShop("c");
      shops.push(shopC);
      const created = await ensureDefaultProvider(shopC.client, shopC.businessId);
      if ("error" in created) throw new Error(created.error);
      const { data, error } = await shopC.client
        .from("providers")
        .select("id, name")
        .eq("business_id", shopC.businessId)
        .is("deleted_at", null);
      if (error) throw error;
      assert((data ?? []).some((row) => row.name === "Main"), "default provider missing");
    });
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((err) => {
        console.error(`cleanup ${shop.slug}: ${err instanceof Error ? err.message : err}`);
      });
    }
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
