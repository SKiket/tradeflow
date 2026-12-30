/**
 * Step 59b — seller bookings screens, routes and RLS.
 * Throwaway ZZ-TEST-BOOKS-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 *
 *   npx --yes tsx scripts/verify-bookings-seller.mts
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const PORT = new URL(BASE).port || "3000";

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

const { ensureDefaultProvider } = await import("../src/lib/bookings/default-provider.ts");
const { replaceProviderHours, overlappingConfirmedBookings } = await import(
  "../src/lib/bookings/hours.ts"
);
const { updateSellerBookingStatus } = await import("../src/lib/bookings/update-status.ts");
const { mergeBookingsFlag, isBookingsEnabled } = await import("../src/lib/bookings/feature-flag.ts");
const { availableSlots } = await import("../src/lib/bookings/availability.ts");
const { shopHm } = await import("../src/lib/bookings/seller-time.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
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
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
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
  return `+44770095${String(phoneSeq).padStart(4, "0")}`;
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  client: SupabaseClient;
  token: string;
  providerId: string;
};

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-books-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG || slug.startsWith("herbal")) throw new Error("refusing pilot");
  const email = `zz-books-${tag}-${suffix}@example.com`;
  const password = `ZzBooks-${tag}!aA1`;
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
      name: `ZZ-TEST-BOOKS-${tag}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      feature_flags: { bookings: true, keep_me: true },
      timezone: "Europe/London",
      booking_min_notice_minutes: 0,
      booking_max_advance_days: 365,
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
  const { data: session, error: sErr } = await client.auth.signInWithPassword({ email, password });
  if (sErr || !session.session) throw sErr ?? new Error("no session");
  const provider = await ensureDefaultProvider(admin, business.id as string);
  if ("error" in provider) throw new Error(provider.error);
  return {
    userId: created.user.id,
    email,
    password,
    businessId: business.id as string,
    slug: business.slug as string,
    client,
    token: session.session.access_token,
    providerId: provider.id,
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

let server: ReturnType<typeof spawn> | null = null;
let startedServer = false;

async function ensureServer() {
  const up = await fetch(`${BASE}/login`).then((r) => r.ok || r.status === 307, () => false);
  if (up) return;
  server = spawn(
    process.execPath,
    [resolve(root, "node_modules/next/dist/bin/next"), "dev", "-p", PORT],
    {
      cwd: root,
      env: { ...process.env, TWILIO_DRY_RUN: "true", RATE_LIMIT_DISABLED: "true" },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  startedServer = true;
  for (let i = 0; i < 90; i += 1) {
    if (await fetch(`${BASE}/login`).then((r) => r.ok || r.status === 307, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("local server did not start");
}

function stopServer() {
  if (startedServer && server?.pid) {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(server.pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      server.kill("SIGTERM");
    }
  }
}

function projectRef() {
  const host = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname;
  return host.split(".")[0];
}

function authCookie(shop: Shop) {
  return `sb-${projectRef()}-auth-token=${encodeURIComponent(
    JSON.stringify({
      access_token: shop.token,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: "verify",
    }),
  )}`;
}

async function api(
  shop: Shop,
  path: string,
  body: Record<string, unknown>,
) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${shop.token}`,
    },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as {
    error?: string;
    bookingId?: string;
    bookingRef?: string;
  };
  return { status: response.status, json };
}

async function main() {
  const shops: Shop[] = [];
  try {
    await ensureServer();
    const shopA = await createShop("a");
    shops.push(shopA);
    const shopB = await createShop("b");
    shops.push(shopB);

    let serviceId = "";
    await check("create, edit and archive a service", async () => {
      const created = await shopA.client
        .from("services")
        .insert({
          business_id: shopA.businessId,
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
      if (created.error) throw created.error;
      serviceId = created.data.id as string;
      const edited = await shopA.client
        .from("services")
        .update({ name: "Cut and finish", duration_minutes: 45 })
        .eq("id", serviceId)
        .eq("business_id", shopA.businessId);
      if (edited.error) throw edited.error;
      const archived = await shopA.client
        .from("services")
        .update({ active: false, deleted_at: new Date().toISOString() })
        .eq("id", serviceId);
      if (archived.error) throw archived.error;
      const restored = await shopA.client
        .from("services")
        .update({ active: true, deleted_at: null, name: "Cut", duration_minutes: 60 })
        .eq("id", serviceId);
      if (restored.error) throw restored.error;
    });

    await check("database rejects an invalid deposit", async () => {
      const bad = await shopA.client.from("services").insert({
        business_id: shopA.businessId,
        name: "Free deposit",
        duration_minutes: 30,
        price_pence: 0,
        payment_mode: "deposit",
        deposit_type: "percent",
        deposit_value: 30,
      });
      assert(bad.error, "invalid deposit was accepted");
    });

    await check("weekly hours save replaces the week", async () => {
      const first = await replaceProviderHours(shopA.client, {
        businessId: shopA.businessId,
        providerId: shopA.providerId,
        intervals: [{ weekday: 0, opens: "09:00", closes: "17:00" }],
      });
      assert(first.ok, first.ok ? "" : first.error);
      const second = await replaceProviderHours(shopA.client, {
        businessId: shopA.businessId,
        providerId: shopA.providerId,
        intervals: [
          { weekday: 0, opens: "09:00", closes: "12:00" },
          { weekday: 0, opens: "13:00", closes: "17:00" },
        ],
      });
      assert(second.ok, second.ok ? "" : second.error);
      const { data } = await shopA.client
        .from("opening_hours")
        .select("opens, closes")
        .eq("provider_id", shopA.providerId)
        .eq("weekday", 0);
      assert((data ?? []).length === 2, "week was not replaced");
    });

    await check("overlapping hours are rejected and the old week remains", async () => {
      const before = await shopA.client
        .from("opening_hours")
        .select("opens, closes")
        .eq("provider_id", shopA.providerId)
        .order("opens");
      const failed = await replaceProviderHours(shopA.client, {
        businessId: shopA.businessId,
        providerId: shopA.providerId,
        intervals: [
          { weekday: 0, opens: "09:00", closes: "13:00" },
          { weekday: 0, opens: "12:00", closes: "17:00" },
        ],
      });
      assert(!failed.ok, "overlap was accepted");
      const after = await shopA.client
        .from("opening_hours")
        .select("opens, closes")
        .eq("provider_id", shopA.providerId)
        .order("opens");
      assert(JSON.stringify(before.data) === JSON.stringify(after.data), "old week was lost");
    });

    const monday = "2027-01-04";
    await check("time off add, overlap warning data, and delete", async () => {
      const start = "2027-01-04T10:00:00.000Z";
      const end = "2027-01-04T11:00:00.000Z";
      const booking = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: start,
        buyerName: "Pat",
        buyerPhone: fakePhone(),
      });
      assert(booking.status === 200, booking.json.error ?? "seed booking failed");
      const { data: rows } = await shopA.client
        .from("bookings")
        .select("starts_at, ends_at, status, buyer_name, booking_ref")
        .eq("business_id", shopA.businessId);
      const overlaps = overlappingConfirmedBookings(
        (rows ?? []) as never,
        "2027-01-04T09:30:00.000Z",
        "2027-01-04T12:00:00.000Z",
      );
      assert(overlaps.length >= 1, "overlap warning data missing");
      const inserted = await shopA.client
        .from("time_off")
        .insert({
          business_id: shopA.businessId,
          provider_id: null,
          starts_at: "2027-01-05T09:00:00.000Z",
          ends_at: "2027-01-05T12:00:00.000Z",
          reason: "Closed",
        })
        .select("id")
        .single();
      if (inserted.error) throw inserted.error;
      const removed = await shopA.client
        .from("time_off")
        .delete()
        .eq("id", inserted.data.id)
        .eq("business_id", shopA.businessId);
      if (removed.error) throw removed.error;
      void monday;
      void end;
    });

    let bookingId = "";
    await check("manual booking succeeds", async () => {
      const created = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T13:00:00.000Z",
        buyerName: "Alex",
        buyerPhone: "07700950099",
      });
      assert(created.status === 200, created.json.error ?? "create failed");
      bookingId = created.json.bookingId ?? "";
      assert(bookingId, "missing booking id");
    });

    await check("a second booking for the same slot fails with a friendly message", async () => {
      const again = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T13:00:00.000Z",
        buyerName: "Alex 2",
        buyerPhone: fakePhone(),
      });
      assert(again.status === 409, `status ${again.status}`);
      assert(/just taken|not free/i.test(again.json.error ?? ""), again.json.error ?? "no message");
    });

    await check("back-to-back booking succeeds", async () => {
      const next = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T14:00:00.000Z",
        buyerName: "Sam",
        buyerPhone: fakePhone(),
      });
      assert(next.status === 200, next.json.error ?? "back-to-back failed");
    });

    await check("reschedule into a free slot succeeds", async () => {
      const moved = await api(shopA, `/api/dashboard/bookings/${bookingId}/reschedule`, {
        startsAt: "2027-01-04T15:00:00.000Z",
      });
      assert(moved.status === 200, moved.json.error ?? "reschedule failed");
    });

    await check("reschedule into a taken slot fails and leaves the original unchanged", async () => {
      const before = await shopA.client
        .from("bookings")
        .select("starts_at, ends_at")
        .eq("id", bookingId)
        .single();
      const moved = await api(shopA, `/api/dashboard/bookings/${bookingId}/reschedule`, {
        startsAt: "2027-01-04T14:00:00.000Z",
      });
      assert(moved.status === 409, `status ${moved.status}`);
      const after = await shopA.client
        .from("bookings")
        .select("starts_at, ends_at")
        .eq("id", bookingId)
        .single();
      assert(before.data?.starts_at === after.data?.starts_at, "original booking moved");
    });

    await check("valid status transition succeeds", async () => {
      const result = await updateSellerBookingStatus(shopA.client, {
        businessId: shopA.businessId,
        bookingId,
        status: "completed",
      });
      assert(result.ok, result.ok ? "" : result.error);
    });

    await check("invalid and final status changes are rejected", async () => {
      const again = await updateSellerBookingStatus(shopA.client, {
        businessId: shopA.businessId,
        bookingId,
        status: "cancelled",
      });
      assert(!again.ok, "final booking was changed");
    });

    await check("cancel frees the slot", async () => {
      const created = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T16:00:00.000Z",
        buyerName: "Cancel me",
        buyerPhone: fakePhone(),
      });
      assert(created.status === 200, created.json.error ?? "create failed");
      const cancelled = await updateSellerBookingStatus(shopA.client, {
        businessId: shopA.businessId,
        bookingId: created.json.bookingId!,
        status: "cancelled",
      });
      assert(cancelled.ok, cancelled.ok ? "" : cancelled.error);
      const again = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T16:00:00.000Z",
        buyerName: "Reuse",
        buyerPhone: fakePhone(),
      });
      assert(again.status === 200, again.json.error ?? "slot not freed");
    });

    await check("another shop cannot read or write this shop bookings or services", async () => {
      const services = await shopB.client.from("services").select("id").eq("business_id", shopA.businessId);
      assert((services.data ?? []).length === 0, "shop B read services");
      const bookings = await shopB.client.from("bookings").select("id").eq("business_id", shopA.businessId);
      assert((bookings.data ?? []).length === 0, "shop B read bookings");
      const created = await api(shopB, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T09:00:00.000Z",
        buyerName: "Hijack",
        buyerPhone: fakePhone(),
      });
      assert(created.status >= 400, "shop B created a booking on shop A service");
      const moved = await api(shopB, `/api/dashboard/bookings/${bookingId}/reschedule`, {
        startsAt: "2027-01-04T09:00:00.000Z",
      });
      assert(moved.status >= 400, "shop B rescheduled shop A booking");
    });

    await check("override skips hours but not overlap", async () => {
      const outside = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T18:00:00.000Z",
        buyerName: "Late",
        buyerPhone: fakePhone(),
        overrideHours: true,
      });
      assert(outside.status === 200, outside.json.error ?? "override hours failed");
      const clash = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T18:00:00.000Z",
        buyerName: "Late 2",
        buyerPhone: fakePhone(),
        overrideHours: true,
      });
      assert(clash.status === 409, "override skipped overlap");
    });

    await check("feature flag off hides nav data and redirects bookings pages", async () => {
      const { data } = await shopA.client
        .from("businesses")
        .select("feature_flags")
        .eq("id", shopA.businessId)
        .maybeSingle();
      const merged = mergeBookingsFlag(data?.feature_flags, false);
      assert(merged.keep_me === true, "other flags were overwritten");
      const { error } = await shopA.client
        .from("businesses")
        .update({ feature_flags: merged })
        .eq("id", shopA.businessId);
      if (error) throw error;
      const { data: after } = await shopA.client
        .from("businesses")
        .select("feature_flags")
        .eq("id", shopA.businessId)
        .maybeSingle();
      assert(!isBookingsEnabled(after?.feature_flags), "flag still on");
      const page = await fetch(`${BASE}/dashboard/bookings`, {
        redirect: "manual",
        headers: { Cookie: authCookie(shopA) },
      });
      assert(
        page.status === 307 || page.status === 302 || page.status === 303,
        `expected redirect, got ${page.status}`,
      );
      const location = page.headers.get("location") ?? "";
      assert(/settings|login/i.test(location), `redirected to ${location}`);
      const apiOff = await api(shopA, "/api/dashboard/bookings", {
        serviceId,
        startsAt: "2027-01-04T09:00:00.000Z",
        buyerName: "Off",
        buyerPhone: fakePhone(),
      });
      assert(apiOff.status === 403, "route still open with flag off");
    });

    await check("DST slot picker skips the spring gap and keeps autumn unique", async () => {
      const spring = availableSlots({
        now: new Date("2027-03-01T00:00:00.000Z"),
        timezone: "Europe/London",
        service: { durationMinutes: 60, bufferMinutes: 0 },
        openingHours: [{ weekday: 7, start: "00:00", end: "04:00" }],
        timeOff: [],
        blockingBookings: [],
        minNoticeMinutes: 0,
        maxAdvanceDays: 365,
        slotStepMinutes: 60,
        fromDate: "2027-03-28",
        toDate: "2027-03-28",
      });
      const springSlots = spring[0]?.slots ?? [];
      const springLocal = springSlots.map((iso) => shopHm(new Date(iso), "Europe/London"));
      assert(!springLocal.includes("01:00"), "spring gap offered");
      assert(springLocal.includes("00:00") && springLocal.includes("02:00"), "spring valid hours missing");
      const autumn = availableSlots({
        now: new Date("2027-10-01T00:00:00.000Z"),
        timezone: "Europe/London",
        service: { durationMinutes: 60, bufferMinutes: 0 },
        openingHours: [{ weekday: 7, start: "00:00", end: "04:00" }],
        timeOff: [],
        blockingBookings: [],
        minNoticeMinutes: 0,
        maxAdvanceDays: 365,
        slotStepMinutes: 60,
        fromDate: "2027-10-31",
        toDate: "2027-10-31",
      });
      const autumnSlots = autumn[0]?.slots ?? [];
      assert(new Set(autumnSlots).size === autumnSlots.length, "autumn duplicate starts");
    });
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((err) => {
        console.error(`cleanup ${shop.slug}: ${err instanceof Error ? err.message : err}`);
      });
    }
    stopServer();
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
