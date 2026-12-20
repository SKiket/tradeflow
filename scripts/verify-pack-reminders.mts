/**
 * Step 34b-3a — seller pack reminders.
 * Throwaway ZZ-TEST-PACKRM-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Pure checks always; DB checks skip
 * until 20261220220000_pack_reminders.sql is applied.
 *
 *   npx --yes tsx scripts/verify-pack-reminders.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";

import { POST as packRemindersPost } from "../src/app/api/cron/pack-reminders/route.ts";
import {
  packReminderText,
  runPackReminders,
} from "../src/lib/cron/pack-reminders.ts";
import { londonClock } from "../src/lib/orders/delivery-estimate.ts";
import {
  isReminder1Order,
  isReminder2Order,
  reminder1Due,
  reminder2Due,
} from "../src/lib/orders/pack-reminder-schedule.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split(
    "\n",
  )) {
    const tline = line.trim();
    if (!tline || tline.startsWith("#")) continue;
    const eq = tline.indexOf("=");
    if (eq === -1) continue;
    let v = tline.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[tline.slice(0, eq)] = v;
  }
  return env;
}

const fileEnv = loadEnv();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-PACKRM-${tag}`;
const UK_DISPATCH = {
  dispatch_address_line1: "27 Old Gloucester Street",
  dispatch_city: "London",
  dispatch_postcode: "WC1N 3AX",
};
const DEFAULT_SCHEDULE = {
  dispatchDays: [1, 2, 3, 4, 5],
  cutoffHour: 15,
  handlingDays: 0,
};

type Shop = {
  userId: string;
  businessId: string;
  sellerPhone: string;
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];
const skipped: string[] = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

function fakePhone(): string {
  return `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
}

const HEARTBEAT_COLS = [
  "last_started_at",
  "last_success_at",
  "last_status",
  "last_error_summary",
  "consecutive_failures",
  "updated_at",
  "last_run_summary",
] as const;

type HeartbeatSnap = Record<string, unknown> | null;

async function snapshotHeartbeat(job: string): Promise<HeartbeatSnap> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .eq("job_name", job)
    .maybeSingle();
  if (error) throw error;
  return (data as Record<string, unknown> | null) ?? null;
}

async function restoreHeartbeat(job: string, snap: HeartbeatSnap) {
  if (!snap) {
    await admin.from("cron_heartbeats").delete().eq("job_name", job);
    return;
  }
  const { error } = await admin.from("cron_heartbeats").upsert(
    {
      job_name: snap.job_name,
      last_started_at: snap.last_started_at ?? null,
      last_success_at: snap.last_success_at ?? null,
      last_status: snap.last_status ?? null,
      last_error_summary: snap.last_error_summary ?? null,
      consecutive_failures: snap.consecutive_failures ?? null,
      updated_at: snap.updated_at ?? null,
      last_run_summary: snap.last_run_summary ?? null,
    },
    { onConflict: "job_name" },
  );
  if (error) throw error;
}

function heartbeatMatches(before: HeartbeatSnap, after: HeartbeatSnap): boolean {
  if (!before && !after) return true;
  if (!before || !after) return false;
  return HEARTBEAT_COLS.every(
    (col) => String(before[col] ?? "") === String(after[col] ?? ""),
  );
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-packrm-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-packrm-${tag}-${suffix}@example.com`;
  const password = `ZzPackRm-${tag}!aA1`;
  const sellerPhone = fakePhone();
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      ...UK_DISPATCH,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    businessId: business.id as string,
    sellerPhone,
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id, thread_id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  const threadIds = [
    ...new Set(
      (orders ?? [])
        .map((o) => (o as { thread_id?: string | null }).thread_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (threadIds.length) {
    await admin.from("messages").delete().in("thread_id", threadIds);
  }
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId);
  const customerIds = (customers ?? []).map((c) => c.id as string);
  if (customerIds.length) {
    await admin.from("messages").delete().in("customer_id", customerIds);
    await admin.from("customers").delete().in("id", customerIds);
  }
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("orders")
    .select("pack_reminder_1_at, pack_reminder_2_at")
    .limit(1);
  if (error) {
    console.warn("DB pack reminder columns missing.", error.message);
    return false;
  }
  return true;
}

async function createCustomer(businessId: string) {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: "Pack Reminder Buyer",
      preferred_language: "en",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function openSellerWindow(shop: Shop, lang: "en" | "fr" = "en") {
  const now = new Date().toISOString();
  const { data } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (data?.id) {
    const { error } = await admin
      .from("customers")
      .update({ last_customer_message_at: now, preferred_language: lang })
      .eq("id", data.id);
    if (error) throw error;
    return;
  }
  const { error } = await admin.from("customers").insert({
    business_id: shop.businessId,
    phone_e164: shop.sellerPhone,
    name: "Pack Reminder Seller",
    preferred_language: lang,
    last_customer_message_at: now,
  });
  if (error) throw error;
}

async function createOrder(
  businessId: string,
  customerId: string,
  opts: {
    status?: string;
    delivery?: "delivery" | "collect";
    packed?: boolean;
    dispatchBy: string;
  },
) {
  const parcels = [{ size: "small", weightGrams: 500, units: 1 }];
  const packed = Boolean(opts.packed);
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-PR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: opts.status ?? "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.delivery ?? "delivery",
      delivery_service: "standard",
      delivery_fee_pence: 449,
      delivery_courier_cost_pence: 285,
      delivery_parcels: parcels,
      packed_at: packed ? new Date().toISOString() : null,
      packed_parcels: packed ? parcels : null,
      dispatch_by: opts.dispatchBy,
      shipping_address: {
        line1: "10 Downing Street",
        city: "London",
        postcode: "SW1A 2AA",
        country: "GB",
      },
    })
    .select("id, order_ref, status")
    .single();
  if (error) throw error;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, status, packed_at, dispatch_by, pack_reminder_1_at, pack_reminder_2_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function sellerTexts(shop: Shop): Promise<string[]> {
  const { data: customer } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (!customer) return [];
  const { data } = await admin
    .from("messages")
    .select("normalised_text, template_key")
    .eq("customer_id", customer.id)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

async function sellerTemplateKeys(shop: Shop): Promise<string[]> {
  const { data: customer } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (!customer) return [];
  const { data } = await admin
    .from("messages")
    .select("template_key")
    .eq("customer_id", customer.id)
    .eq("direction", "outbound");
  return (data ?? []).map((row) => String(row.template_key ?? ""));
}

function addDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map((part) => Number.parseInt(part, 10));
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 0;
  let heartbeatBefore: HeartbeatSnap = null;
  let heartbeatCaptured = false;

  try {
    const r1HourA = new Date("2026-07-15T12:00:00.000Z"); // 13:00 London BST
    const r1HourB = new Date("2026-07-15T13:00:00.000Z"); // 14:00 London BST
    const r2Hour = new Date("2026-07-15T08:00:00.000Z"); // 09:00 London BST
    const r2Next = new Date("2026-07-15T09:00:00.000Z"); // 10:00 London BST
    const midday = new Date("2026-07-15T11:00:00.000Z"); // 12:00 London BST
    const gmtR1 = new Date("2026-01-14T13:00:00.000Z"); // 13:00 London GMT
    const sunday = new Date("2026-12-20T13:00:00.000Z");
    const holiday = new Date("2026-12-25T13:00:00.000Z");

    check(
      "reminder1Due at cutoff-2 BST",
      reminder1Due(r1HourA, DEFAULT_SCHEDULE) === true,
    );
    check(
      "reminder1Due at cutoff-1 BST",
      reminder1Due(r1HourB, DEFAULT_SCHEDULE) === true,
    );
    check(
      "reminder1Due false at midday",
      reminder1Due(midday, DEFAULT_SCHEDULE) === false,
    );
    check(
      "reminder2Due at 09:00 London",
      reminder2Due(r2Hour, DEFAULT_SCHEDULE) === true,
    );
    check(
      "reminder2Due false at midday",
      reminder2Due(midday, DEFAULT_SCHEDULE) === false,
    );
    check(
      "non-dispatch day reminder1 and reminder2 false",
      reminder1Due(sunday, DEFAULT_SCHEDULE) === false &&
        reminder2Due(sunday, DEFAULT_SCHEDULE) === false,
    );
    check(
      "bank holiday reminder1 and reminder2 false",
      reminder1Due(holiday, DEFAULT_SCHEDULE) === false &&
        reminder2Due(holiday, DEFAULT_SCHEDULE) === false,
    );
    check(
      "GMT hour: 13:00 UTC is reminder1Due",
      reminder1Due(gmtR1, DEFAULT_SCHEDULE) === true &&
        reminder1Due(new Date("2026-01-14T12:00:00.000Z"), DEFAULT_SCHEDULE) ===
          false,
    );
    check(
      "cut-off 0 only hour 0",
      reminder1Due(new Date("2026-07-14T23:00:00.000Z"), {
        ...DEFAULT_SCHEDULE,
        cutoffHour: 0,
      }) === true &&
        reminder1Due(r1HourA, { ...DEFAULT_SCHEDULE, cutoffHour: 0 }) === false,
    );
    check(
      "cut-off 1 only hour 0",
      reminder1Due(new Date("2026-07-14T23:00:00.000Z"), {
        ...DEFAULT_SCHEDULE,
        cutoffHour: 1,
      }) === true &&
        reminder1Due(new Date("2026-07-15T00:00:00.000Z"), {
          ...DEFAULT_SCHEDULE,
          cutoffHour: 1,
        }) === false,
    );

    const today = "2026-07-15";
    const yesterday = "2026-07-14";
    const open = {
      status: "PAID",
      delivery_method: "delivery",
      packed_at: null,
      deleted_at: null,
      dispatch_by: today,
      pack_reminder_1_at: null,
      pack_reminder_2_at: null,
    };
    check("R1 selects due-today unpacked", isReminder1Order(open, today) === true);
    check(
      "R1 selects late unpacked",
      isReminder1Order({ ...open, dispatch_by: yesterday }, today) === true,
    );
    check(
      "R1 skips already reminded",
      isReminder1Order({ ...open, pack_reminder_1_at: "2026-07-15T12:00:00Z" }, today) ===
        false,
    );
    check(
      "R1 skips packed",
      isReminder1Order({ ...open, packed_at: "2026-07-15T10:00:00Z" }, today) ===
        false,
    );
    check(
      "R1 skips dispatched",
      isReminder1Order({ ...open, status: "DISPATCHED" }, today) === false,
    );
    check(
      "R1 skips collect",
      isReminder1Order({ ...open, delivery_method: "collect" }, today) === false,
    );
    check(
      "R1 skips unpaid",
      isReminder1Order({ ...open, status: "AWAITING_PAYMENT" }, today) === false,
    );
    check(
      "R2 selects late unpacked",
      isReminder2Order({ ...open, dispatch_by: yesterday }, today) === true,
    );
    check(
      "R2 skips due today",
      isReminder2Order(open, today) === false,
    );
    check(
      "R2 skips already reminded",
      isReminder2Order(
        {
          ...open,
          dispatch_by: yesterday,
          pack_reminder_2_at: "2026-07-15T08:00:00Z",
        },
        today,
      ) === false,
    );
    check(
      "R2 skips packed / dispatched / collect / unpaid",
      isReminder2Order(
        { ...open, dispatch_by: yesterday, packed_at: "2026-07-15T10:00:00Z" },
        today,
      ) === false &&
        isReminder2Order(
          { ...open, dispatch_by: yesterday, status: "DISPATCHED" },
          today,
        ) === false &&
        isReminder2Order(
          { ...open, dispatch_by: yesterday, delivery_method: "collect" },
          today,
        ) === false &&
        isReminder2Order(
          { ...open, dispatch_by: yesterday, status: "AWAITING_PAYMENT" },
          today,
        ) === false,
    );

    heartbeatBefore = await snapshotHeartbeat("pack-reminders");
    heartbeatCaptured = true;
    {
      const missing = await packRemindersPost(
        new NextRequest("http://localhost/api/cron/pack-reminders", {
          method: "POST",
        }),
      );
      const wrong = await packRemindersPost(
        new NextRequest("http://localhost/api/cron/pack-reminders", {
          method: "POST",
          headers: { "x-cron-secret": "definitely-not-the-secret" },
        }),
      );
      check(
        "cron route rejects missing/wrong CRON_SHARED_SECRET",
        missing.status === 401 && wrong.status === 401,
        `missing=${missing.status} wrong=${wrong.status}`,
      );
    }

    if (!(await columnsReady())) {
      skipped.push(
        "DB pack-reminder checks skipped until 20261220220000_pack_reminders.sql is applied",
      );
    } else {
      const shopA = await createShop("a");
      const shopB = await createShop("b");
      const shopC = await createShop("c");
      const shopD = await createShop("d");
      shops.push(shopA, shopB, shopC, shopD);
      await openSellerWindow(shopA);
      await openSellerWindow(shopB);
      await openSellerWindow(shopC, "fr");
      await openSellerWindow(shopD);
      const customerA = await createCustomer(shopA.businessId);
      const customerB = await createCustomer(shopB.businessId);
      const customerC = await createCustomer(shopC.businessId);
      const customerD = await createCustomer(shopD.businessId);
      const todayA = londonClock(r1HourA).ymd;
      const lateA = addDays(todayA, -1);
      const ids = [shopA.businessId, shopB.businessId, shopC.businessId, shopD.businessId];

      const dueToday = await createOrder(shopA.businessId, customerA, {
        dispatchBy: todayA,
      });
      const first = await runPackReminders(admin, {
        now: r1HourA,
        businessIds: [shopA.businessId],
      });
      const dueAfter = await readOrder(dueToday.id as string);
      const toldOnce = await sellerTexts(shopA);
      check(
        "R1 window: unpacked due-today order sends one grouped message and sets timestamp",
        Boolean(dueAfter?.pack_reminder_1_at) &&
          toldOnce.length === 1 &&
          /1 orders still to pack before your 15:00 cut-off/.test(toldOnce[0] ?? "") &&
          first.reminder1Sent === 1,
        JSON.stringify({ dueAfter, told: toldOnce, first }),
      );
      const second = await runPackReminders(admin, {
        now: r1HourB,
        businessIds: [shopA.businessId],
      });
      const toldTwice = await sellerTexts(shopA);
      check(
        "second run in the next window hour sends no second message",
        toldTwice.length === 1 && second.reminder1Sent === 0,
        JSON.stringify({ second, told: toldTwice.length }),
      );

      const threeA = await createOrder(shopA.businessId, customerA, {
        dispatchBy: todayA,
      });
      const threeB = await createOrder(shopA.businessId, customerA, {
        dispatchBy: todayA,
      });
      const threeC = await createOrder(shopA.businessId, customerA, {
        dispatchBy: todayA,
      });
      const grouped = await runPackReminders(admin, {
        now: r1HourA,
        businessIds: [shopA.businessId],
      });
      const threeRows = await Promise.all(
        [threeA, threeB, threeC].map((row) => readOrder(row.id as string)),
      );
      const toldGrouped = await sellerTexts(shopA);
      check(
        "R1 with 3 due orders sends ONE message listing 3 and timestamps all",
        grouped.reminder1Sent === 1 &&
          grouped.ordersCovered === 3 &&
          threeRows.every((row) => Boolean(row?.pack_reminder_1_at)) &&
          toldGrouped.length === 2 &&
          /3 orders still to pack before your 15:00 cut-off/.test(
            toldGrouped[1] ?? "",
          ),
        JSON.stringify({ grouped, threeRows, told: toldGrouped }),
      );

      const late = await createOrder(shopB.businessId, customerB, {
        dispatchBy: lateA,
      });
      const r2 = await runPackReminders(admin, {
        now: r2Hour,
        businessIds: [shopB.businessId],
      });
      const lateAfter = await readOrder(late.id as string);
      const r2Told = await sellerTexts(shopB);
      check(
        "R2 window: late unpacked order sends one message and sets timestamp",
        Boolean(lateAfter?.pack_reminder_2_at) &&
          r2.reminder2Sent === 1 &&
          r2Told.length === 1 &&
          /orders are late/.test(r2Told[0] ?? "") &&
          !/buy the labels automatically/.test(r2Told[0] ?? ""),
        JSON.stringify({ lateAfter, r2, r2Told }),
      );

      await admin
        .from("orders")
        .update({ pack_reminder_2_at: null })
        .eq("id", late.id);
      await admin
        .from("businesses")
        .update({ auto_labels_enabled: true })
        .eq("id", shopB.businessId);
      const r2Flag = await runPackReminders(admin, {
        now: r2Next,
        businessIds: [shopB.businessId],
        autoBuyUnpackedAfterReminder: true,
      });
      const r2FlagTold = await sellerTexts(shopB);
      check(
        "R2 with injected auto-buy flag and auto_labels_enabled true includes the sentence",
        r2Flag.reminder2Sent === 1 &&
          /buy the labels automatically at 15:00/.test(r2FlagTold[1] ?? ""),
        JSON.stringify({ r2Flag, text: r2FlagTold[1] }),
      );

      await admin
        .from("orders")
        .update({ pack_reminder_2_at: null })
        .eq("id", late.id);
      await admin
        .from("businesses")
        .update({ auto_labels_enabled: false })
        .eq("id", shopB.businessId);
      const r2Off = await runPackReminders(admin, {
        now: r2Hour,
        businessIds: [shopB.businessId],
        autoBuyUnpackedAfterReminder: true,
      });
      const r2OffTold = await sellerTexts(shopB);
      check(
        "R2 with auto_labels_enabled false omits the auto-buy sentence",
        r2Off.reminder2Sent === 1 &&
          !/buy the labels automatically/.test(r2OffTold[2] ?? ""),
        JSON.stringify({ r2Off, text: r2OffTold[2] }),
      );
      await admin
        .from("businesses")
        .update({ auto_labels_enabled: true })
        .eq("id", shopB.businessId);

      const failOrder = await createOrder(shopD.businessId, customerD, {
        dispatchBy: todayA,
      });
      const failed = await runPackReminders(admin, {
        now: r1HourA,
        businessIds: [shopD.businessId],
        notify: async () => ({
          attempted: true,
          ok: false,
          reason: "outside_window_or_failed",
        }),
      });
      const failAfter = await readOrder(failOrder.id as string);
      check(
        "failed send leaves timestamp null",
        failAfter?.pack_reminder_1_at == null && failed.notifyFailures === 1,
        JSON.stringify({ failAfter, failed }),
      );
      const retried = await runPackReminders(admin, {
        now: r1HourB,
        businessIds: [shopD.businessId],
      });
      const retryAfter = await readOrder(failOrder.id as string);
      const retryTold = await sellerTexts(shopD);
      check(
        "next hour inside the window retries and sets the timestamp",
        Boolean(retryAfter?.pack_reminder_1_at) &&
          retried.reminder1Sent === 1 &&
          retryTold.length === 1,
        JSON.stringify({ retryAfter, retried, retryTold }),
      );

      const packed = await createOrder(shopA.businessId, customerA, {
        packed: true,
        dispatchBy: todayA,
      });
      const dispatched = await createOrder(shopA.businessId, customerA, {
        status: "DISPATCHED",
        dispatchBy: todayA,
      });
      const collect = await createOrder(shopA.businessId, customerA, {
        delivery: "collect",
        dispatchBy: todayA,
      });
      const unpaid = await createOrder(shopA.businessId, customerA, {
        status: "AWAITING_PAYMENT",
        dispatchBy: todayA,
      });
      await runPackReminders(admin, {
        now: r1HourA,
        businessIds: [shopA.businessId],
      });
      const neverRows = await Promise.all(
        [packed, dispatched, collect, unpaid].map((row) =>
          readOrder(row.id as string),
        ),
      );
      check(
        "packed, dispatched, collect, and unpaid orders are never reminded",
        neverRows.every(
          (row) =>
            row?.pack_reminder_1_at == null && row?.pack_reminder_2_at == null,
        ),
        JSON.stringify(neverRows),
      );

      const outsideOrder = await createOrder(shopC.businessId, customerC, {
        dispatchBy: todayA,
      });
      await runPackReminders(admin, {
        now: midday,
        businessIds: [shopC.businessId],
      });
      await runPackReminders(admin, {
        now: sunday,
        businessIds: [shopC.businessId],
      });
      await runPackReminders(admin, {
        now: holiday,
        businessIds: [shopC.businessId],
      });
      const outsideAfter = await readOrder(outsideOrder.id as string);
      const outsideTold = await sellerTexts(shopC);
      check(
        "outside the windows / non-dispatch day / bank holiday sends nothing",
        outsideAfter?.pack_reminder_1_at == null && outsideTold.length === 0,
        JSON.stringify({ outsideAfter, outsideTold }),
      );

      const shopCDue = await createOrder(shopC.businessId, customerC, {
        dispatchBy: todayA,
      });
      const shopBLate = await createOrder(shopB.businessId, customerB, {
        dispatchBy: lateA,
      });
      await admin
        .from("orders")
        .update({ pack_reminder_2_at: "2026-07-15T08:00:00.000Z" })
        .eq("id", late.id);
      const isolated = await runPackReminders(admin, {
        now: r1HourA,
        businessIds: [shopC.businessId],
      });
      const cAfter = await readOrder(shopCDue.id as string);
      const bAfter = await readOrder(shopBLate.id as string);
      const frTold = await sellerTexts(shopC);
      check(
        "another shop's orders never touched",
        Boolean(cAfter?.pack_reminder_1_at) &&
          bAfter?.pack_reminder_1_at == null &&
          isolated.reminder1Sent === 1,
        JSON.stringify({ isolated, cAfter, bAfter }),
      );
      check(
        "FR text correct, includes the real cut-off hour, contains no ids or costs",
        /encore à emballer avant votre heure limite de 15:00/.test(
          frTold[0] ?? "",
        ) &&
          !(frTold[0] ?? "").includes(shopCDue.id as string) &&
          !/£|pence|€/.test(frTold[0] ?? ""),
        frTold[0] ?? "",
      );

      const failShopOrder = await createOrder(shopD.businessId, customerD, {
        dispatchBy: todayA,
      });
      const okShopOrder = await createOrder(shopA.businessId, customerA, {
        dispatchBy: todayA,
      });
      const mixed = await runPackReminders(admin, {
        now: r1HourA,
        businessIds: [shopD.businessId, shopA.businessId],
        notify: async (params) => {
          if (params.businessId === shopD.businessId) {
            throw new Error("simulated shop notify failure");
          }
          const { notifySellerOfPackReminder } = await import(
            "../src/lib/support/notify-seller.ts"
          );
          return notifySellerOfPackReminder(params);
        },
      });
      const dFail = await readOrder(failShopOrder.id as string);
      const aOk = await readOrder(okShopOrder.id as string);
      check(
        "one shop failing does not stop another",
        dFail?.pack_reminder_1_at == null &&
          Boolean(aOk?.pack_reminder_1_at) &&
          mixed.notifyFailures >= 1 &&
          mixed.reminder1Sent >= 1,
        JSON.stringify({ mixed, dFail, aOk }),
      );

      const enText = packReminderText({
        kind: "reminder",
        lang: "en",
        orderCount: 2,
        cutoffHour: 14,
        url: "https://jelillow.com/dashboard/orders?status=to_pack",
        autoBuyNudge: false,
      });
      check(
        "EN text correct, includes the real cut-off hour, contains no ids or costs",
        enText ===
          "2 orders still to pack before your 14:00 cut-off: https://jelillow.com/dashboard/orders?status=to_pack" &&
          !/£|pence/.test(enText),
        enText,
      );

      const keys = (
        await Promise.all(shops.map((shop) => sellerTemplateKeys(shop)))
      ).flat();
      check(
        "seller_needs_attention is never used",
        keys.every((key) => key !== "seller_needs_attention"),
        JSON.stringify(keys),
      );

      void ids;
    }
  } catch (err) {
    console.error("verify-pack-reminders crashed:", err);
    exitCode = 1;
  } finally {
    if (heartbeatCaptured) {
      try {
        await restoreHeartbeat("pack-reminders", heartbeatBefore);
      } catch (e) {
        console.error(
          "heartbeat restore failed",
          e instanceof Error ? e.message : e,
        );
      }
    }
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  if (heartbeatCaptured) {
    try {
      const heartbeatAfter = await snapshotHeartbeat("pack-reminders");
      check(
        "heartbeat row restored after the run",
        heartbeatMatches(heartbeatBefore, heartbeatAfter),
        JSON.stringify({ before: heartbeatBefore, after: heartbeatAfter }),
      );
    } catch (e) {
      fail(
        "heartbeat row restored after the run",
        e instanceof Error ? e.message : String(e),
      );
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
  );
  if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed > 0) exitCode = 1;

  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
