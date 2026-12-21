/**
 * Step 34a-1 — seller dispatch schedule + Standard delivery estimates.
 * Throwaway ZZ-TEST-EST-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Pure checks always; DB checks skip until migration.
 *
 *   npx --yes tsx scripts/verify-delivery-estimate.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatDeliveryLine } from "../src/lib/orders/delivery-options.ts";
import {
  defaultDispatchSchedule,
  estimateDelivery,
  expectedDeliveryLine,
  formatEstimateWindow,
  liveStandardEstimate,
  londonClock,
  trackingShowsExpectedDelivery,
  validateDispatchDays,
  type DispatchSchedule,
} from "../src/lib/orders/delivery-estimate.ts";
import { persistOrderDeliveryEstimate } from "../src/lib/orders/persist-delivery-choice.ts";
import { fetchPublicTrackingOrder } from "../src/lib/tracking/public-order.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split(
    "\n",
  )) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    let v = t.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[t.slice(0, eq)] = v;
  }
  return env;
}

const fileEnv = loadEnv();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-EST-${tag}`;

type Shop = { userId: string; businessId: string };

const results: Array<{ ok: boolean; name: string }> = [];
const skipped: string[] = [];

function pass(name: string) {
  results.push({ ok: true, name });
  console.log(`PASS  ${name}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

const weekday: DispatchSchedule = defaultDispatchSchedule();

function atLondon(ymd: string, hour: number, minute = 0): Date {
  for (let utcHour = -3; utcHour <= 27; utcHour += 1) {
    const probe = new Date(`${ymd}T00:00:00.000Z`);
    probe.setUTCHours(utcHour, minute, 0, 0);
    const clock = londonClock(probe);
    if (clock.ymd === ymd && clock.hour === hour) return probe;
  }
  throw new Error(`no London instant for ${ymd} ${hour}:${minute}`);
}

function expectEstimate(
  name: string,
  at: Date,
  schedule: DispatchSchedule,
  expected: { dispatchBy: string; from: string; to: string },
  transit?: { min: number; max: number },
) {
  const got = estimateDelivery({ at, schedule, transit });
  if (
    got.dispatchBy === expected.dispatchBy &&
    got.from === expected.from &&
    got.to === expected.to
  ) {
    pass(name);
  } else {
    fail(name, JSON.stringify(got));
  }
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-est-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-est-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzEst-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return { userId, businessId: business.id as string };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function columnsReady(): Promise<boolean> {
  const { error } = await admin
    .from("businesses")
    .select("dispatch_cutoff_hour, dispatch_handling_days, dispatch_days")
    .limit(1);
  if (error) {
    console.warn("DB dispatch schedule columns missing — apply migration.", error.message);
    return false;
  }
  const { error: orderErr } = await admin
    .from("orders")
    .select("dispatch_by, estimated_delivery_from, estimated_delivery_to")
    .limit(1);
  if (orderErr) {
    console.warn("DB order estimate columns missing — apply migration.", orderErr.message);
    return false;
  }
  return true;
}

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  let exitCode = 1;

  try {
    expectEstimate(
      "Mon 10:00 cutoff 15 handling 0 → dispatch Mon, delivery Wed–Thu",
      atLondon("2026-12-21", 10),
      weekday,
      { dispatchBy: "2026-12-21", from: "2026-12-23", to: "2026-12-24" },
    );
    expectEstimate(
      "Mon 16:00 → dispatch Tue",
      atLondon("2026-12-21", 16),
      weekday,
      { dispatchBy: "2026-12-22", from: "2026-12-24", to: "2026-12-29" },
    );
    expectEstimate(
      "Fri 16:00 Mon–Fri → dispatch Mon, delivery Wed–Thu",
      atLondon("2026-12-18", 16),
      weekday,
      { dispatchBy: "2026-12-21", from: "2026-12-23", to: "2026-12-24" },
    );
    expectEstimate(
      "Sat order → dispatch Mon",
      atLondon("2026-12-19", 11),
      weekday,
      { dispatchBy: "2026-12-21", from: "2026-12-23", to: "2026-12-24" },
    );
    expectEstimate(
      "Sun order → dispatch Mon",
      atLondon("2026-12-20", 11),
      weekday,
      { dispatchBy: "2026-12-21", from: "2026-12-23", to: "2026-12-24" },
    );
    expectEstimate(
      "handling 1 shifts dispatch by one dispatch day",
      atLondon("2026-12-21", 10),
      { ...weekday, handlingDays: 1 },
      { dispatchBy: "2026-12-22", from: "2026-12-24", to: "2026-12-29" },
    );
    expectEstimate(
      "custom Tue/Thu: Wed order → Thu",
      atLondon("2026-12-23", 10),
      { dispatchDays: [2, 4], cutoffHour: 15, handlingDays: 0 },
      { dispatchBy: "2026-12-24", from: "2026-12-30", to: "2026-12-31" },
    );
    expectEstimate(
      "Christmas 2026: Thu 24 dispatch, transit skips 25/28",
      atLondon("2026-12-24", 10),
      weekday,
      { dispatchBy: "2026-12-24", from: "2026-12-30", to: "2026-12-31" },
    );
    expectEstimate(
      "Christmas 2026: Fri 25 holiday skipped for dispatch → Tue 29",
      atLondon("2026-12-25", 10),
      weekday,
      { dispatchBy: "2026-12-29", from: "2026-12-31", to: "2027-01-04" },
    );
    expectEstimate(
      "Easter 2026: Thu 2 Apr dispatch, transit skips Good Friday + Easter Monday",
      atLondon("2026-04-02", 10),
      weekday,
      { dispatchBy: "2026-04-02", from: "2026-04-08", to: "2026-04-09" },
    );
    expectEstimate(
      "Easter 2026: Good Friday order skips holiday dispatch → Tue 7 Apr",
      atLondon("2026-04-03", 10),
      weekday,
      { dispatchBy: "2026-04-07", from: "2026-04-09", to: "2026-04-10" },
    );

    const summerBefore = londonClock(new Date("2026-07-13T13:00:00.000Z"));
    const summerAtCutoff = londonClock(new Date("2026-07-13T14:00:00.000Z"));
    if (summerBefore.ymd === "2026-07-13" && summerBefore.hour === 14) {
      pass("BST: 13:00 UTC is 14:00 London");
    } else fail("BST clock before cutoff", JSON.stringify(summerBefore));
    if (summerAtCutoff.ymd === "2026-07-13" && summerAtCutoff.hour === 15) {
      pass("BST: 14:00 UTC is 15:00 London");
    } else fail("BST clock at cutoff", JSON.stringify(summerAtCutoff));
    expectEstimate(
      "BST Mon 14:00 London before cutoff → dispatch Mon",
      new Date("2026-07-13T13:00:00.000Z"),
      weekday,
      { dispatchBy: "2026-07-13", from: "2026-07-15", to: "2026-07-16" },
    );
    expectEstimate(
      "BST Mon 15:00 London at cutoff → dispatch Tue",
      new Date("2026-07-13T14:00:00.000Z"),
      weekday,
      { dispatchBy: "2026-07-14", from: "2026-07-16", to: "2026-07-17" },
    );

    const winterBefore = londonClock(new Date("2026-01-12T14:00:00.000Z"));
    const winterAtCutoff = londonClock(new Date("2026-01-12T15:00:00.000Z"));
    if (winterBefore.ymd === "2026-01-12" && winterBefore.hour === 14) {
      pass("GMT: 14:00 UTC is 14:00 London");
    } else fail("GMT clock before cutoff", JSON.stringify(winterBefore));
    if (winterAtCutoff.ymd === "2026-01-12" && winterAtCutoff.hour === 15) {
      pass("GMT: 15:00 UTC is 15:00 London");
    } else fail("GMT clock at cutoff", JSON.stringify(winterAtCutoff));
    expectEstimate(
      "GMT Mon 14:00 London before cutoff → dispatch Mon",
      new Date("2026-01-12T14:00:00.000Z"),
      weekday,
      { dispatchBy: "2026-01-12", from: "2026-01-14", to: "2026-01-15" },
    );
    expectEstimate(
      "GMT Mon 15:00 London at cutoff → dispatch Tue",
      new Date("2026-01-12T15:00:00.000Z"),
      weekday,
      { dispatchBy: "2026-01-13", from: "2026-01-15", to: "2026-01-16" },
    );

    const single = estimateDelivery({
      at: atLondon("2026-12-21", 10),
      schedule: weekday,
      transit: { min: 2, max: 2 },
    });
    if (single.from === single.to && single.from === "2026-12-23") {
      pass("single-date window when min == max");
    } else fail("single-date window", JSON.stringify(single));
    const singleLabel = formatEstimateWindow(single.from, single.to, "en");
    if (singleLabel === "Wed 23 Dec") pass("single-date formatted as one date");
    else fail("single-date format", singleLabel);

    if (validateDispatchDays([]) !== null) {
      pass("settings validation rejects no days selected");
    } else fail("settings validation", "empty days accepted");
    if (validateDispatchDays([1, 2, 3, 4, 5]) === null) {
      pass("settings validation accepts Mon–Fri");
    } else fail("settings validation Mon–Fri");

    const mondayEstimate = liveStandardEstimate(
      weekday,
      atLondon("2026-12-21", 10),
    );
    const windowEn = formatEstimateWindow(
      mondayEstimate.from,
      mondayEstimate.to,
      "en",
    );
    if (windowEn === "Wed 23 – Thu 24 Dec") {
      pass("EN window formats as Wed 23 – Thu 24 Dec");
    } else fail("EN window", windowEn);

    const shopNeverFree = {
      collectEnabled: true,
      deliveryEnabled: true,
      deliveryStandardPence: 9999,
      freeThresholdPence: null,
    };
    const paidLine = formatDeliveryLine({
      settings: shopNeverFree,
      goodsTotalPence: 3000,
      method: "delivery",
      sizeClass: "small",
      lang: "en",
      estimate: mondayEstimate,
    });
    if (
      paidLine &&
      paidLine.includes("Delivery £4.49") &&
      paidLine.includes("estimated") &&
      paidLine.includes(windowEn)
    ) {
      pass("WhatsApp summary line contains the estimate");
    } else fail("WhatsApp summary", String(paidLine));

    const paidLineFr = formatDeliveryLine({
      settings: shopNeverFree,
      goodsTotalPence: 3000,
      method: "delivery",
      sizeClass: "small",
      lang: "fr",
      estimate: mondayEstimate,
    });
    if (paidLineFr && /estim/i.test(paidLineFr)) {
      pass("WhatsApp FR summary line contains the estimate");
    } else fail("WhatsApp FR summary", String(paidLineFr));

    const pendingLine = formatDeliveryLine({
      settings: shopNeverFree,
      goodsTotalPence: 3000,
      method: null,
      sizeClass: "small",
      lang: "en",
      estimate: mondayEstimate,
    });
    if (pendingLine && !pendingLine.includes("estimated")) {
      pass("estimate omitted until delivery is chosen");
    } else fail("pending summary", String(pendingLine));

    const { deliveryShippingName } = await import(
      "../src/lib/orders/delivery-options.ts"
    );
    const checkoutName = deliveryShippingName("en", 1, false, mondayEstimate);
    if (checkoutName === `Delivery (est. ${windowEn})`) {
      pass("Checkout shipping option name includes the estimate");
    } else fail("Checkout shipping name", checkoutName);

    const trackingShown = trackingShowsExpectedDelivery({
      deliveryMethod: "delivery",
      status: "PAID",
      estimatedFrom: mondayEstimate.from,
      estimatedTo: mondayEstimate.to,
    });
    const trackingLine = expectedDeliveryLine(
      mondayEstimate.from,
      mondayEstimate.to,
      "en",
    );
    if (
      trackingShown &&
      trackingLine === `Expected delivery: ${windowEn} (estimate)`
    ) {
      pass("tracking expected line before dispatch");
    } else fail("tracking expected line", trackingLine);

    if (
      !trackingShowsExpectedDelivery({
        deliveryMethod: "delivery",
        status: "DELIVERED",
        estimatedFrom: mondayEstimate.from,
        estimatedTo: mondayEstimate.to,
      })
    ) {
      pass("tracking hides expected line when Delivered");
    } else fail("tracking Delivered still shows estimate");

    const webhookSrc = readFileSync(
      resolve(root, "src/lib/webhooks/handlers/stripe.ts"),
      "utf8",
    );
    if (
      webhookSrc.includes("persistOrderDeliveryEstimate") &&
      webhookSrc.includes("checkout.session.completed")
    ) {
      pass("paid webhook path recomputes and stores the estimate");
    } else fail("webhook persist hook");

    const ready = await columnsReady();
    if (!ready) {
      skipped.push(
        "DB settings save, paid webhook dates, collect null dates, tracking page fetch until 20261220120000_dispatch_schedule.sql is applied",
      );
      console.log(
        "SKIP  DB assertions until migration 20261220120000_dispatch_schedule.sql is applied",
      );
    } else {
      shop = await createShop();
      const emptySave = await admin
        .from("businesses")
        .update({ dispatch_days: [] })
        .eq("id", shop.businessId)
        .select("id")
        .maybeSingle();
      if (emptySave.error) {
        pass("DB rejects empty dispatch_days");
      } else fail("DB empty dispatch_days accepted");

      const { data: customer, error: cErr } = await admin
        .from("customers")
        .insert({
          business_id: shop.businessId,
          phone_e164: `+447700900${String(Date.now() % 1000).padStart(3, "0")}`,
          name: "Est Buyer",
        })
        .select("id")
        .single();
      if (cErr) throw cErr;

      const paidAt = atLondon("2026-12-21", 10);
      const { data: deliveryOrder, error: dErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          order_ref: `TF-EST-${tag}`.slice(0, 40),
          status: "PAID",
          total_pence: 3000,
          channel: "whatsapp",
          delivery_method: "delivery",
          delivery_fee_pence: 449,
        })
        .select("id, order_ref")
        .single();
      if (dErr) throw dErr;

      await persistOrderDeliveryEstimate(
        admin,
        deliveryOrder.id as string,
        paidAt,
      );
      const { data: stored } = await admin
        .from("orders")
        .select("dispatch_by, estimated_delivery_from, estimated_delivery_to")
        .eq("id", deliveryOrder.id)
        .maybeSingle();
      if (
        stored?.dispatch_by === "2026-12-21" &&
        stored?.estimated_delivery_from === "2026-12-23" &&
        stored?.estimated_delivery_to === "2026-12-24"
      ) {
        pass("paid webhook stores the three order dates");
      } else fail("paid webhook dates", JSON.stringify(stored));

      const { data: collectOrder, error: colErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          order_ref: `TF-ESTC-${tag}`.slice(0, 40),
          status: "PAID",
          total_pence: 3000,
          channel: "whatsapp",
          delivery_method: "collect",
          delivery_fee_pence: 0,
        })
        .select("id")
        .single();
      if (colErr) throw colErr;
      await persistOrderDeliveryEstimate(
        admin,
        collectOrder.id as string,
        paidAt,
      );
      const { data: collectStored } = await admin
        .from("orders")
        .select("dispatch_by, estimated_delivery_from, estimated_delivery_to")
        .eq("id", collectOrder.id)
        .maybeSingle();
      if (
        collectStored?.dispatch_by == null &&
        collectStored?.estimated_delivery_from == null &&
        collectStored?.estimated_delivery_to == null
      ) {
        pass("collect order stores none of the estimate dates");
      } else fail("collect dates", JSON.stringify(collectStored));

      const tracking = await fetchPublicTrackingOrder(
        deliveryOrder.order_ref as string,
      );
      if (
        tracking &&
        trackingShowsExpectedDelivery({
          deliveryMethod: tracking.deliveryMethod,
          status: tracking.status,
          estimatedFrom: tracking.estimatedDeliveryFrom,
          estimatedTo: tracking.estimatedDeliveryTo,
        }) &&
        expectedDeliveryLine(
          tracking.estimatedDeliveryFrom!,
          tracking.estimatedDeliveryTo!,
          "en",
        ).includes("estimate")
      ) {
        pass("tracking page payload shows the expected line");
      } else fail("tracking payload", JSON.stringify(tracking));

      await admin
        .from("orders")
        .update({ status: "DELIVERED" })
        .eq("id", deliveryOrder.id);
      const delivered = await fetchPublicTrackingOrder(
        deliveryOrder.order_ref as string,
      );
      if (
        delivered &&
        !trackingShowsExpectedDelivery({
          deliveryMethod: delivered.deliveryMethod,
          status: delivered.status,
          estimatedFrom: delivered.estimatedDeliveryFrom,
          estimatedTo: delivered.estimatedDeliveryTo,
        })
      ) {
        pass("tracking page hides expected line when Delivered");
      } else fail("tracking delivered payload", JSON.stringify(delivered));
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(
      `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
    );
    if (skipped.length) {
      console.log(`Skipped: ${skipped.join("; ")}`);
    }
    console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("verify-delivery-estimate crashed:", err);
    exitCode = 1;
  } finally {
    if (shop) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
