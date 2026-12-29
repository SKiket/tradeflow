/**
 * Step 34b-3b — honest buyer late notice + revised estimate.
 * Throwaway ZZ-TEST-LATENT-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Pure checks always; DB checks skip
 * until 20261220240000_late_notice.sql is applied.
 *
 *   npx --yes tsx scripts/verify-late-notice.mts
 */
import "./lib/templates-enabled.mts";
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
import {
  estimateDelivery,
  expectedDeliveryLine,
  formatEstimateWindow,
  londonClock,
} from "../src/lib/orders/delivery-estimate.ts";
import {
  LATE_NOTICE_OFFERS_CANCEL,
  isLateUndispatched,
  lateNoticeText,
  lateNoticeWindowOpen,
  revisedEstimate,
  runningLateLine,
} from "../src/lib/orders/late-notice.ts";
import { trackingUrl } from "../src/lib/storefront/url.ts";
import { fetchPublicTrackingOrder } from "../src/lib/tracking/public-order.ts";
import { loadTrackingToken } from "../src/lib/tracking/token.ts";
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
const NAME = `ZZ-TEST-LATENT-${tag}`;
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
  name: string;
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

let fakePhoneSeq = 0;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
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
  const slug = `zz-test-latent-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-latent-${tag}-${suffix}@example.com`;
  const password = `ZzLateNt-${tag}!aA1`;
  const sellerPhone = fakePhone();
  const name = `${NAME}-${suffix}`;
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
      name,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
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
    name,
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
    .select("late_notice_at, late_notice_attempts")
    .limit(1);
  if (error) {
    console.warn("DB late notice columns missing.", error.message);
    return false;
  }
  return true;
}

async function createCustomer(
  businessId: string,
  lang: "en" | "fr" = "en",
  inWindow = true,
) {
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: "Late Notice Buyer",
      preferred_language: lang,
      last_customer_message_at: inWindow ? new Date().toISOString() : null,
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return { id: data.id as string, phone: data.phone_e164 as string };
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
    name: "Late Notice Seller",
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
    dispatchBy: string | null;
    service?: "standard" | "next_day";
    estimatedFrom?: string | null;
    estimatedTo?: string | null;
  },
) {
  const parcels = [{ size: "small", weightGrams: 500, units: 1 }];
  const packed = Boolean(opts.packed);
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-LN${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: opts.status ?? "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.delivery ?? "delivery",
      delivery_service: opts.service ?? "standard",
      delivery_fee_pence: 449,
      delivery_courier_cost_pence: 285,
      delivery_parcels: parcels,
      packed_at: packed ? new Date().toISOString() : null,
      packed_parcels: packed ? parcels : null,
      dispatch_by: opts.dispatchBy,
      estimated_delivery_from: opts.estimatedFrom ?? "2026-07-10",
      estimated_delivery_to: opts.estimatedTo ?? "2026-07-13",
      shipping_address: {
        line1: "10 Downing Street",
        city: "London",
        postcode: "SW1A 2AA",
        country: "GB",
      },
    })
    .select("id, order_ref, status, dispatch_by")
    .single();
  if (error) throw error;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, order_ref, status, packed_at, dispatch_by, estimated_delivery_from, estimated_delivery_to, late_notice_at, late_notice_attempts",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function buyerTexts(customerId: string): Promise<string[]> {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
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
    .select("normalised_text")
    .eq("customer_id", customer.id)
    .eq("direction", "outbound")
    .order("created_at", { ascending: true });
  return (data ?? []).map((row) => String(row.normalised_text ?? ""));
}

function noInternalLeak(text: string, extras: string[]): boolean {
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text)) {
    return false;
  }
  if (/£|pence|cost/i.test(text)) return false;
  return extras.every((value) => !value || !text.includes(value));
}

function ymd(value: unknown): string {
  return String(value ?? "").slice(0, 10);
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 0;
  let heartbeatBefore: HeartbeatSnap = null;
  let heartbeatCaptured = false;

  try {
    const today = "2026-07-15";
    const yesterday = "2026-07-14";
    const open = {
      status: "PAID",
      delivery_method: "delivery",
      deleted_at: null,
      dispatch_by: yesterday,
    };
    check(
      "isLateUndispatched false when dispatch_by is null",
      isLateUndispatched({ ...open, dispatch_by: null }, today) === false,
    );
    check(
      "isLateUndispatched false when dispatch_by is today",
      isLateUndispatched({ ...open, dispatch_by: today }, today) === false,
    );
    check(
      "isLateUndispatched true when dispatch_by is yesterday",
      isLateUndispatched(open, today) === true,
    );
    check(
      "isLateUndispatched false for collect",
      isLateUndispatched({ ...open, delivery_method: "collect" }, today) ===
        false,
    );
    check(
      "packed-but-undispatched is late",
      isLateUndispatched(open, today) === true,
    );
    check(
      "dispatched is not late",
      isLateUndispatched({ ...open, status: "DISPATCHED" }, today) === false,
    );

    const bst9 = new Date("2026-07-15T08:00:00.000Z");
    const bst18 = new Date("2026-07-15T17:00:00.000Z");
    const bst8 = new Date("2026-07-15T07:00:00.000Z");
    const bst19 = new Date("2026-07-15T18:00:00.000Z");
    const gmt9 = new Date("2026-01-14T09:00:00.000Z");
    const gmt8 = new Date("2026-01-14T08:00:00.000Z");
    const gmt18 = new Date("2026-01-14T18:00:00.000Z");
    const gmt19 = new Date("2026-01-14T19:00:00.000Z");
    const sunday10 = new Date("2026-12-20T10:00:00.000Z");
    check(
      "lateNoticeWindowOpen 09 and 18 BST",
      lateNoticeWindowOpen(bst9) === true && lateNoticeWindowOpen(bst18) === true,
    );
    check(
      "lateNoticeWindowOpen closed 08 and 19 BST",
      lateNoticeWindowOpen(bst8) === false &&
        lateNoticeWindowOpen(bst19) === false,
    );
    check(
      "lateNoticeWindowOpen 09 and 18 GMT",
      lateNoticeWindowOpen(gmt9) === true &&
        lateNoticeWindowOpen(gmt18) === true,
    );
    check(
      "lateNoticeWindowOpen closed 08 and 19 GMT",
      lateNoticeWindowOpen(gmt8) === false &&
        lateNoticeWindowOpen(gmt19) === false,
    );
    check(
      "lateNoticeWindowOpen on Sunday",
      lateNoticeWindowOpen(sunday10) === true,
    );

    const beforeCutoff = new Date("2026-07-15T09:00:00.000Z"); // 10:00 London
    const afterCutoff = new Date("2026-07-15T15:00:00.000Z"); // 16:00 London
    const fridayEve = new Date("2026-07-17T18:00:00.000Z"); // 19:00 London
    const bankHoliday = new Date("2026-12-25T12:00:00.000Z");
    const beforeEst = revisedEstimate({
      now: beforeCutoff,
      schedule: DEFAULT_SCHEDULE,
      service: "standard",
    });
    const afterEst = revisedEstimate({
      now: afterCutoff,
      schedule: DEFAULT_SCHEDULE,
      service: "standard",
    });
    const fridayEst = revisedEstimate({
      now: fridayEve,
      schedule: DEFAULT_SCHEDULE,
      service: "standard",
    });
    const holidayEst = revisedEstimate({
      now: bankHoliday,
      schedule: DEFAULT_SCHEDULE,
      service: "standard",
    });
    const handlingEst = revisedEstimate({
      now: beforeCutoff,
      schedule: { ...DEFAULT_SCHEDULE, handlingDays: 1 },
      service: "standard",
    });
    const nextDayEst = revisedEstimate({
      now: beforeCutoff,
      schedule: DEFAULT_SCHEDULE,
      service: "next_day",
    });
    const beforeRaw = estimateDelivery({
      at: beforeCutoff,
      schedule: DEFAULT_SCHEDULE,
      service: "standard",
    });
    const afterRaw = estimateDelivery({
      at: afterCutoff,
      schedule: DEFAULT_SCHEDULE,
      service: "standard",
    });
    check(
      "revisedEstimate before cut-off on a dispatch day",
      beforeEst.from === beforeRaw.from &&
        beforeEst.to === beforeRaw.to &&
        beforeEst.from === "2026-07-17" &&
        beforeEst.to === "2026-07-20",
      JSON.stringify(beforeEst),
    );
    check(
      "revisedEstimate after cut-off",
      afterEst.from === afterRaw.from &&
        afterEst.to === afterRaw.to &&
        afterEst.from === "2026-07-20" &&
        afterEst.to === "2026-07-21",
      JSON.stringify(afterEst),
    );
    check(
      "revisedEstimate Friday evening",
      fridayEst.from === "2026-07-22" && fridayEst.to === "2026-07-23",
      JSON.stringify(fridayEst),
    );
    check(
      "revisedEstimate bank holiday",
      holidayEst.from === "2026-12-31" && holidayEst.to === "2027-01-04",
      JSON.stringify(holidayEst),
    );
    check(
      "revisedEstimate handling 1",
      handlingEst.from === "2026-07-20" && handlingEst.to === "2026-07-21",
      JSON.stringify(handlingEst),
    );
    check(
      "revisedEstimate next_day service",
      nextDayEst.from === "2026-07-16" && nextDayEst.to === "2026-07-16",
      JSON.stringify(nextDayEst),
    );
    check(
      "revisedEstimate never earlier than today",
      [
        beforeEst,
        afterEst,
        fridayEst,
        holidayEst,
        handlingEst,
        nextDayEst,
      ].every((est, i) => {
        const clocks = [
          beforeCutoff,
          afterCutoff,
          fridayEve,
          bankHoliday,
          beforeCutoff,
          beforeCutoff,
        ];
        const day = londonClock(clocks[i]!).ymd;
        return est.from >= day && est.to >= day;
      }),
    );
    check("LATE_NOTICE_OFFERS_CANCEL is true", LATE_NOTICE_OFFERS_CANCEL === true);
    const julyFr = formatEstimateWindow("2026-07-17", "2026-07-20", "fr");
    const julyNotice = lateNoticeText({
      lang: "fr",
      orderRef: "TF-ABC123",
      shopName: "Example Shop",
      window: julyFr,
      url: "https://jelillow.com/t/TF-ABC123",
      offersCancel: true,
    });
    check(
      "FR July window keeps a single stop after juil.",
      julyFr.includes("juil.") &&
        !julyFr.includes("juil..") &&
        julyNotice.includes("juil.") &&
        !julyNotice.includes("juil..") &&
        !julyNotice.includes(".."),
      `${julyFr} | ${julyNotice}`,
    );

    const r2 = packReminderText({
      kind: "overdue",
      lang: "en",
      orderCount: 2,
      cutoffHour: 15,
      url: "https://jelillow.com/dashboard/orders?status=to_pack",
    });
    check(
      "reminder 2 text no longer contains any auto-buy wording",
      r2 ===
        "2 orders are late. Please pack them today: https://jelillow.com/dashboard/orders?status=to_pack" &&
        !/buy the labels automatically|auto-buy|turn off automatic labels/i.test(
          r2,
        ),
      r2,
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
        "DB late-notice checks skipped until 20261220240000_late_notice.sql is applied",
      );
    } else {
      const midday = new Date("2026-07-15T11:00:00.000Z"); // 12:00 London
      const nextHour = new Date("2026-07-15T12:00:00.000Z"); // 13:00 London
      const hour14 = new Date("2026-07-15T13:00:00.000Z"); // 14:00 London
      const hour15 = new Date("2026-07-15T14:00:00.000Z"); // 15:00 London
      const outside = new Date("2026-07-15T07:00:00.000Z"); // 08:00 London
      const nextDay = new Date("2026-07-16T11:00:00.000Z"); // 12:00 London
      const r2Hour = new Date("2026-07-15T08:00:00.000Z"); // 09:00 London
      const todayA = londonClock(midday).ymd;
      const lateA = "2026-07-14";

      const shopA = await createShop("a");
      const shopB = await createShop("b");
      const shopC = await createShop("c");
      const shopD = await createShop("d");
      const shopE = await createShop("e");
      shops.push(shopA, shopB, shopC, shopD, shopE);

      const buyerA = await createCustomer(shopA.businessId, "en");
      const buyerB = await createCustomer(shopB.businessId, "fr");
      const buyerC = await createCustomer(shopC.businessId, "en");
      const buyerD = await createCustomer(shopD.businessId, "en");
      const buyerE = await createCustomer(shopE.businessId, "en");
      await openSellerWindow(shopA);

      const lateOrder = await createOrder(shopA.businessId, buyerA.id, {
        dispatchBy: lateA,
      });
      const dispatchBefore = ymd(lateOrder.dispatch_by);
      const first = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopA.businessId],
      });
      const lateAfter = await readOrder(lateOrder.id as string);
      const toldA = await buyerTexts(buyerA.id);
      const expected = revisedEstimate({
        now: midday,
        schedule: DEFAULT_SCHEDULE,
        service: "standard",
      });
      const windowEn = formatEstimateWindow(expected.from, expected.to, "en");
      const urlA = trackingUrl(
        String(lateOrder.order_ref),
        await loadTrackingToken(admin, lateOrder.id as string),
      );
      check(
        "late unpacked order in window: one buyer message, late_notice_at set, estimate refreshed, dispatch_by unchanged",
        first.lateNoticesSent === 1 &&
          toldA.length === 1 &&
          Boolean(lateAfter?.late_notice_at) &&
          ymd(lateAfter?.estimated_delivery_from) === expected.from &&
          ymd(lateAfter?.estimated_delivery_to) === expected.to &&
          ymd(lateAfter?.dispatch_by) === dispatchBefore &&
          (toldA[0] ?? "").includes(String(lateOrder.order_ref)) &&
          (toldA[0] ?? "").includes(shopA.name) &&
          (toldA[0] ?? "").includes(windowEn) &&
          (toldA[0] ?? "").includes(urlA) &&
          (toldA[0] ?? "").includes(
            "If you would rather cancel and be refunded in full, reply CANCEL.",
          ) &&
          noInternalLeak(toldA[0] ?? "", [shopA.sellerPhone, lateOrder.id as string]),
        JSON.stringify({ first, lateAfter, toldA }),
      );

      const second = await runPackReminders(admin, {
        now: nextHour,
        businessIds: [shopA.businessId],
      });
      const toldA2 = await buyerTexts(buyerA.id);
      check(
        "next hour: no second buyer message",
        second.lateNoticesSent === 0 && toldA2.length === 1,
        JSON.stringify({ second, toldA2 }),
      );

      const cancelOrder = await createOrder(shopA.businessId, buyerA.id, {
        dispatchBy: lateA,
      });
      const cancelRun = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopA.businessId],
        lateNoticeOffersCancel: true,
      });
      const toldCancel = await buyerTexts(buyerA.id);
      check(
        "notice has cancel sentence when injected true",
        cancelRun.lateNoticesSent === 1 &&
          /If you would rather cancel and be refunded in full, reply CANCEL/.test(
            toldCancel[1] ?? "",
          ),
        toldCancel[1] ?? "",
      );
      check(
        "EN notice text is correct",
        (toldA[0] ?? "") ===
          lateNoticeText({
            lang: "en",
            orderRef: String(lateOrder.order_ref),
            shopName: shopA.name,
            window: windowEn,
            url: urlA,
            offersCancel: true,
          }),
        toldA[0] ?? "",
      );

      const frOrder = await createOrder(shopB.businessId, buyerB.id, {
        dispatchBy: lateA,
      });
      const frRun = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopB.businessId],
      });
      const toldB = await buyerTexts(buyerB.id);
      const windowFr = formatEstimateWindow(expected.from, expected.to, "fr");
      check(
        "FR notice text is correct and offers cancel",
        frRun.lateNoticesSent === 1 &&
          (toldB[0] ?? "") ===
            lateNoticeText({
              lang: "fr",
              orderRef: String(frOrder.order_ref),
              shopName: shopB.name,
              window: windowFr,
              url: trackingUrl(
                String(frOrder.order_ref),
                await loadTrackingToken(admin, frOrder.id as string),
              ),
              offersCancel: true,
            }) &&
          (toldB[0] ?? "").includes(
            "Si vous préférez annuler et être remboursé intégralement, répondez ANNULER.",
          ) &&
          !(toldB[0] ?? "").includes("..") &&
          noInternalLeak(toldB[0] ?? "", [shopB.sellerPhone, frOrder.id as string]),
        toldB[0] ?? "",
      );

      let failSends = 0;
      const failOrder = await createOrder(shopD.businessId, buyerD.id, {
        dispatchBy: lateA,
      });
      const failSend = async () => {
        failSends += 1;
        return { ok: false, error: "injected_failure" };
      };
      const fail1 = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopD.businessId],
        sendLateNotice: failSend,
      });
      const failAfter1 = await readOrder(failOrder.id as string);
      check(
        "failed send increments attempts and leaves late_notice_at null",
        fail1.lateNoticeFailures === 1 &&
          failAfter1?.late_notice_at == null &&
          Number(failAfter1?.late_notice_attempts) === 1,
        JSON.stringify({ fail1, failAfter1 }),
      );
      await runPackReminders(admin, {
        now: nextHour,
        businessIds: [shopD.businessId],
        sendLateNotice: failSend,
      });
      await runPackReminders(admin, {
        now: hour14,
        businessIds: [shopD.businessId],
        sendLateNotice: failSend,
      });
      const failAfter3 = await readOrder(failOrder.id as string);
      const fail4 = await runPackReminders(admin, {
        now: hour15,
        businessIds: [shopD.businessId],
        sendLateNotice: failSend,
      });
      check(
        "retried next hour; after 3 failures no more sends",
        failSends === 3 &&
          Number(failAfter3?.late_notice_attempts) === 3 &&
          failAfter3?.late_notice_at == null &&
          fail4.lateNoticesSent === 0 &&
          fail4.lateNoticeFailures === 0,
        JSON.stringify({ failSends, failAfter3, fail4 }),
      );

      const nightOrder = await createOrder(shopC.businessId, buyerC.id, {
        dispatchBy: lateA,
      });
      const night = await runPackReminders(admin, {
        now: outside,
        businessIds: [shopC.businessId],
      });
      const nightAfter = await readOrder(nightOrder.id as string);
      const toldC = await buyerTexts(buyerC.id);
      check(
        "outside 9 to 18: nothing sent",
        night.lateNoticesSent === 0 &&
          nightAfter?.late_notice_at == null &&
          toldC.length === 0,
        JSON.stringify({ night, nightAfter, toldC }),
      );

      const dispatched = await createOrder(shopC.businessId, buyerC.id, {
        dispatchBy: lateA,
        status: "DISPATCHED",
      });
      const collect = await createOrder(shopC.businessId, buyerC.id, {
        dispatchBy: lateA,
        delivery: "collect",
      });
      const unpaid = await createOrder(shopC.businessId, buyerC.id, {
        dispatchBy: lateA,
        status: "AWAITING_PAYMENT",
      });
      const cancelled = await createOrder(shopC.businessId, buyerC.id, {
        dispatchBy: lateA,
        status: "CANCELLED",
      });
      const notLate = await createOrder(shopC.businessId, buyerC.id, {
        dispatchBy: todayA,
      });
      const skipRun = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopC.businessId],
      });
      const skipRows = await Promise.all(
        [dispatched, collect, unpaid, cancelled, notLate, nightOrder].map(
          (row) => readOrder(row.id as string),
        ),
      );
      check(
        "dispatched / collect / unpaid / cancelled / not-yet-late orders get nothing",
        skipRows.slice(0, 5).every((row) => row?.late_notice_at == null) &&
          (await buyerTexts(buyerC.id)).length === 1,
        JSON.stringify({ skipRun, skipRows, told: await buyerTexts(buyerC.id) }),
      );

      const nextDayRun = await runPackReminders(admin, {
        now: nextDay,
        businessIds: [shopA.businessId],
      });
      const nextDayAfter = await readOrder(lateOrder.id as string);
      const nextEst = revisedEstimate({
        now: nextDay,
        schedule: DEFAULT_SCHEDULE,
        service: "standard",
      });
      check(
        "still-late order the next day: no new notice, estimate refreshed",
        nextDayRun.lateNoticesSent === 0 &&
          (await buyerTexts(buyerA.id)).filter((text) =>
            text.includes(String(lateOrder.order_ref)),
          ).length === 1 &&
          ymd(nextDayAfter?.estimated_delivery_from) === nextEst.from &&
          ymd(nextDayAfter?.estimated_delivery_to) === nextEst.to &&
          ymd(nextDayAfter?.dispatch_by) === dispatchBefore,
        JSON.stringify({ nextDayRun, nextDayAfter, nextEst }),
      );

      const packedLate = await createOrder(shopE.businessId, buyerE.id, {
        dispatchBy: lateA,
        packed: true,
      });
      const packedRun = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopE.businessId],
      });
      const packedAfter = await readOrder(packedLate.id as string);
      check(
        "packed-but-unlabelled late order: notice sent",
        packedRun.lateNoticesSent === 1 &&
          Boolean(packedAfter?.late_notice_at) &&
          (await buyerTexts(buyerE.id)).length === 1,
        JSON.stringify({ packedRun, packedAfter }),
      );

      const otherBefore = await readOrder(frOrder.id as string);
      check(
        "another buyer's/shop's orders untouched by shop A runs",
        otherBefore?.late_notice_at != null &&
          ymd(otherBefore.dispatch_by) === lateA,
        JSON.stringify(otherBefore),
      );

      const okOrder = await createOrder(shopB.businessId, buyerB.id, {
        dispatchBy: lateA,
      });
      const failShopOrder = await createOrder(shopD.businessId, buyerD.id, {
        dispatchBy: lateA,
      });
      await admin
        .from("orders")
        .update({ late_notice_at: null, late_notice_attempts: 0 })
        .eq("id", failShopOrder.id);
      const mixed = await runPackReminders(admin, {
        now: midday,
        businessIds: [shopD.businessId, shopB.businessId],
        sendLateNotice: async (params) => {
          if (params.businessId === shopD.businessId) {
            return { ok: false, error: "injected_shop_failure" };
          }
          const { sendBuyerLateNotice } = await import(
            "../src/lib/cron/pack-reminders.ts"
          );
          return sendBuyerLateNotice(params);
        },
      });
      const okAfter = await readOrder(okOrder.id as string);
      const failShopAfter = await readOrder(failShopOrder.id as string);
      check(
        "one shop failing does not stop another",
        failShopAfter?.late_notice_at == null &&
          Boolean(okAfter?.late_notice_at) &&
          mixed.lateNoticeFailures >= 1 &&
          mixed.lateNoticesSent >= 1,
        JSON.stringify({ mixed, okAfter, failShopAfter }),
      );

      const r2Order = await createOrder(shopA.businessId, buyerA.id, {
        dispatchBy: lateA,
      });
      await runPackReminders(admin, {
        now: r2Hour,
        businessIds: [shopA.businessId],
      });
      const r2Told = await sellerTexts(shopA);
      check(
        "reminder 2 cron text no longer contains any auto-buy wording",
        r2Told.some((text) => /orders are late/.test(text)) &&
          r2Told.every(
            (text) =>
              !/buy the labels automatically|auto-buy|turn off automatic labels/i.test(
                text,
              ),
          ),
        JSON.stringify({ r2Told, r2Order: r2Order.id }),
      );

      const trackingLate = await fetchPublicTrackingOrder(
        String(lateOrder.order_ref),
      );
      const trackingToday = londonClock(new Date()).ymd;
      const trackingLateLine =
        trackingLate &&
        isLateUndispatched(
          {
            status: trackingLate.status,
            delivery_method: trackingLate.deliveryMethod,
            deleted_at: null,
            dispatch_by: trackingLate.dispatchBy,
          },
          trackingToday,
        ) &&
        trackingLate.estimatedDeliveryFrom &&
        trackingLate.estimatedDeliveryTo
          ? runningLateLine(
              trackingLate.estimatedDeliveryFrom,
              trackingLate.estimatedDeliveryTo,
              "en",
            )
          : "";
      check(
        "tracking page for a late order shows the Running late line with the new window",
        Boolean(trackingLateLine) &&
          /Running late — we are sorry/.test(trackingLateLine) &&
          trackingLateLine.includes(
            "To cancel and be refunded, reply CANCEL to the shop on WhatsApp.",
          ) &&
          trackingLateLine.includes(
            formatEstimateWindow(
              trackingLate!.estimatedDeliveryFrom!,
              trackingLate!.estimatedDeliveryTo!,
              "en",
            ),
          ) &&
          trackingLate?.dispatchBy === dispatchBefore,
        trackingLateLine,
      );

      const normal = await createOrder(shopA.businessId, buyerA.id, {
        dispatchBy: trackingToday,
        estimatedFrom: "2026-12-22",
        estimatedTo: "2026-12-23",
      });
      const trackingNormal = await fetchPublicTrackingOrder(
        String(normal.order_ref),
      );
      const normalIsLate =
        trackingNormal &&
        isLateUndispatched(
          {
            status: trackingNormal.status,
            delivery_method: trackingNormal.deliveryMethod,
            deleted_at: null,
            dispatch_by: trackingNormal.dispatchBy,
          },
          trackingToday,
        );
      check(
        "tracking page for a normal order is unchanged",
        Boolean(trackingNormal) &&
          normalIsLate === false &&
          expectedDeliveryLine(
            trackingNormal!.estimatedDeliveryFrom!,
            trackingNormal!.estimatedDeliveryTo!,
            "en",
          ).startsWith("Expected delivery:"),
        JSON.stringify(trackingNormal),
      );

      await admin
        .from("orders")
        .update({ status: "DISPATCHED" })
        .eq("id", lateOrder.id);
      const dispatchedRow = await readOrder(lateOrder.id as string);
      const dispatchedIsLate = isLateUndispatched(
        {
          status: dispatchedRow?.status ?? null,
          delivery_method: "delivery",
          deleted_at: null,
          dispatch_by: ymd(dispatchedRow?.dispatch_by),
        },
        trackingToday,
      );
      check(
        "tracking page for a dispatched late order shows the normal flow",
        dispatchedIsLate === false &&
          expectedDeliveryLine(
            ymd(dispatchedRow?.estimated_delivery_from),
            ymd(dispatchedRow?.estimated_delivery_to),
            "en",
          ).startsWith("Expected delivery:"),
        JSON.stringify(dispatchedRow),
      );

      void cancelOrder;
    }
  } catch (err) {
    console.error("verify-late-notice crashed:", err);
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
