/**
 * Collect tracking page: ready only after the seller marks ready.
 * Throwaway ZZ-TEST-TRACKCOL-* only. Never touches herbal-tisane-shop.
 * No sends. Reserved +447700900xxx only. Stripe untouched.
 *
 *   npx --yes tsx scripts/verify-tracking-collect.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { t } from "../src/lib/i18n/index.ts";
import { statusLabel } from "../src/lib/orders/display.ts";
import { ORDER_STATUS } from "../src/lib/orders/status.ts";
import {
  collectMilestoneSteps,
  collectReadyReached,
  collectStatusLine,
  readyForCollectionAtOrNull,
} from "../src/lib/tracking/collect-tracking.ts";
import { deliveryStatusLine } from "../src/lib/tracking/delivery-tracking.ts";
import { fetchPublicTrackingOrder } from "../src/lib/tracking/public-order.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const SUITE_MS = 5 * 60_000;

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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-TRACKCOL-${tag}`;
const suiteStarted = Date.now();

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
};

const results: Array<{
  caseId: string;
  ok: boolean;
  name: string;
  detail: string;
}> = [];
const skipped: Array<{ caseId: string; name: string; reason: string }> = [];

function pass(caseId: string, name: string, detail = "") {
  results.push({ caseId, ok: true, name, detail });
  console.log(`PASS  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(caseId: string, name: string, detail = "") {
  results.push({ caseId, ok: false, name, detail });
  console.error(`FAIL  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(caseId: string, name: string, reason: string) {
  skipped.push({ caseId, name, reason });
  console.warn(`SKIP  ${caseId} ${name} — ${reason}`);
}
function check(caseId: string, name: string, ok: boolean, detail = "") {
  if (ok) pass(caseId, name, detail);
  else fail(caseId, name, detail);
}

function remainingSuiteMs(): number {
  return SUITE_MS - (Date.now() - suiteStarted);
}

async function withCap<T>(
  caseId: string,
  name: string,
  fn: () => Promise<T> | T,
): Promise<T | undefined> {
  const left = remainingSuiteMs();
  if (left <= 0) {
    skip(caseId, name, "suite exceeded 5 minutes");
    return undefined;
  }
  const ms = Math.min(CHECK_MS, left);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${name} exceeded ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("exceeded")) {
      fail(caseId, name, message);
      if (Date.now() - suiteStarted >= SUITE_MS) {
        throw new Error("suite exceeded 5 minutes");
      }
      return undefined;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let fakePhoneSeq = 870;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

const AFTER_PAID = new Set<string>([
  ORDER_STATUS.PAID,
  ORDER_STATUS.DISPATCHED,
  ORDER_STATUS.DELIVERED,
]);
const AFTER_DISPATCHED = new Set<string>([
  ORDER_STATUS.DISPATCHED,
  ORDER_STATUS.DELIVERED,
]);
const AFTER_DELIVERED = new Set<string>([ORDER_STATUS.DELIVERED]);

function deliveryStepsReached(status: string): boolean[] {
  return [
    true,
    AFTER_PAID.has(status),
    AFTER_DISPATCHED.has(status),
    AFTER_DELIVERED.has(status),
  ];
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-trackcol-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-trackcol-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzTrack-${tag}!aA1`,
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
      stripe_charges_enabled: false,
      whatsapp_phone_e164: fakePhone(),
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    businessId: business.id as string,
    slug: business.slug as string,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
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
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error: bizErr } = await admin
    .from("businesses")
    .delete()
    .eq("id", shop.businessId);
  if (bizErr) throw bizErr;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createCustomer(businessId: string) {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: `ZZ-TEST-TRACKCOL ${tag}`,
      preferred_language: "en",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function createOrder(params: {
  shop: Shop;
  customerId: string;
  status: string;
  deliveryMethod: "collect" | "delivery";
  readyAt?: string | null;
}) {
  const insert: Record<string, unknown> = {
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    thread_id: randomUUID(),
    channel: "whatsapp",
    status: params.status,
    total_pence: 500,
    order_ref: `TF-TC${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    delivery_method: params.deliveryMethod,
    delivery_fee_pence: params.deliveryMethod === "delivery" ? 350 : 0,
  };
  if (params.readyAt) insert.ready_for_collection_at = params.readyAt;
  const { data, error } = await admin
    .from("orders")
    .insert(insert)
    .select("id, order_ref, status, delivery_method, ready_for_collection_at")
    .single();
  if (error) throw error;
  return data;
}

async function main() {
  let shop: Shop | null = null;
  try {
    await withCap("a", "collect PAID not ready EN", () => {
      const steps = collectMilestoneSteps("en", ORDER_STATUS.PAID, null);
      const line = collectStatusLine("en", ORDER_STATUS.PAID, null);
      check(
        "a",
        "collect PAID not ready EN",
        steps[1]?.done === false &&
          steps[2]?.done === false &&
          line === t("tracking.paid_awaiting_collection", "en") &&
          line !== t("tracking.ready_to_collect", "en"),
        `ready=${steps[1]?.done} line=${line}`,
      );
    });

    await withCap("b", "collect PAID not ready FR", () => {
      const steps = collectMilestoneSteps("fr", ORDER_STATUS.PAID, null);
      const line = collectStatusLine("fr", ORDER_STATUS.PAID, null);
      check(
        "b",
        "collect PAID not ready FR",
        steps[1]?.done === false &&
          line === t("tracking.paid_awaiting_collection", "fr") &&
          line !== t("tracking.ready_to_collect", "fr"),
        `ready=${steps[1]?.done} line=${line}`,
      );
    });

    await withCap("c", "collect PAID ready", () => {
      const readyAt = "2026-12-27T12:00:00.000Z";
      const steps = collectMilestoneSteps("en", ORDER_STATUS.PAID, readyAt);
      const line = collectStatusLine("en", ORDER_STATUS.PAID, readyAt);
      check(
        "c",
        "collect PAID ready",
        steps[1]?.done === true &&
          steps[2]?.done === false &&
          line === t("tracking.ready_to_collect", "en"),
        `ready=${steps[1]?.done} line=${line}`,
      );
    });

    await withCap("d", "legacy collected with no ready timestamp", () => {
      const steps = collectMilestoneSteps("en", ORDER_STATUS.DELIVERED, null);
      const line = collectStatusLine("en", ORDER_STATUS.DELIVERED, null);
      check(
        "d",
        "legacy collected with no ready timestamp",
        steps.every((step) => step.done) &&
          line === t("tracking.collected", "en") &&
          collectReadyReached({
            status: ORDER_STATUS.DELIVERED,
            readyForCollectionAt: null,
          }),
        `steps=${steps.map((s) => s.done).join(",")} line=${line}`,
      );
    });

    shop = await createShop();
    const customerId = await createCustomer(shop.businessId);

    await withCap("e", "delivery tracking unchanged", async () => {
      const paid = await createOrder({
        shop: shop!,
        customerId,
        status: ORDER_STATUS.PAID,
        deliveryMethod: "delivery",
      });
      const dispatched = await createOrder({
        shop: shop!,
        customerId,
        status: ORDER_STATUS.DISPATCHED,
        deliveryMethod: "delivery",
      });
      const delivered = await createOrder({
        shop: shop!,
        customerId,
        status: ORDER_STATUS.DELIVERED,
        deliveryMethod: "delivery",
      });
      const rows = await Promise.all([
        fetchPublicTrackingOrder(paid.order_ref as string),
        fetchPublicTrackingOrder(dispatched.order_ref as string),
        fetchPublicTrackingOrder(delivered.order_ref as string),
      ]);
      const expected = [
        { status: ORDER_STATUS.PAID, steps: [true, true, false, false] },
        { status: ORDER_STATUS.DISPATCHED, steps: [true, true, true, false] },
        { status: ORDER_STATUS.DELIVERED, steps: [true, true, true, true] },
      ];
      const ok = rows.every((row, i) => {
        const want = expected[i]!;
        return (
          row?.deliveryMethod === "delivery" &&
          row.status === want.status &&
          statusLabel(row.status) === statusLabel(want.status) &&
          deliveryStepsReached(row.status).join(",") === want.steps.join(",")
        );
      });
      check(
        "e",
        "delivery tracking unchanged",
        ok,
        rows
          .map(
            (row) =>
              `${row?.status}:${statusLabel(row?.status ?? "")}:${deliveryStepsReached(row?.status ?? "").join("")}`,
          )
          .join(" | "),
      );
    });

    await withCap("f", "missing column behaves as not ready", () => {
      const missing = readyForCollectionAtOrNull(
        undefined,
        'column "ready_for_collection_at" does not exist',
      );
      const steps = collectMilestoneSteps("en", ORDER_STATUS.PAID, missing);
      const line = collectStatusLine("en", ORDER_STATUS.PAID, missing);
      check(
        "f",
        "missing column behaves as not ready",
        missing === null &&
          steps[1]?.done === false &&
          line === t("tracking.paid_awaiting_collection", "en"),
        `value=${missing} ready=${steps[1]?.done} line=${line}`,
      );
    });

    await withCap("g", "fetchPublicTrackingOrder returns ready timestamp", async () => {
      const readyAt = new Date().toISOString();
      const order = await createOrder({
        shop: shop!,
        customerId,
        status: ORDER_STATUS.PAID,
        deliveryMethod: "collect",
        readyAt,
      });
      const fetched = await fetchPublicTrackingOrder(order.order_ref as string);
      const fetchedMs = fetched?.readyForCollectionAt
        ? Date.parse(fetched.readyForCollectionAt)
        : NaN;
      const wantMs = Date.parse(readyAt);
      check(
        "g",
        "fetchPublicTrackingOrder returns ready timestamp",
        Boolean(fetched) &&
          fetched?.deliveryMethod === "collect" &&
          Number.isFinite(fetchedMs) &&
          Math.abs(fetchedMs - wantMs) < 2000,
        `got=${fetched?.readyForCollectionAt ?? "null"} want=${readyAt}`,
      );
    });

    await withCap("h", "delivery PAID awaiting dispatch EN/FR", () => {
      const paidEn = deliveryStatusLine("en", ORDER_STATUS.PAID);
      const paidFr = deliveryStatusLine("fr", ORDER_STATUS.PAID);
      const dispatched = deliveryStatusLine("en", ORDER_STATUS.DISPATCHED);
      const delivered = deliveryStatusLine("en", ORDER_STATUS.DELIVERED);
      check(
        "h",
        "delivery PAID awaiting dispatch EN/FR",
        paidEn === "Paid. We'll message you when it's on its way." &&
          paidFr === "Payé. Nous vous écrirons quand elle sera en route." &&
          paidEn === t("tracking.paid_awaiting_dispatch", "en") &&
          paidFr === t("tracking.paid_awaiting_dispatch", "fr") &&
          dispatched === statusLabel(ORDER_STATUS.DISPATCHED) &&
          delivered === statusLabel(ORDER_STATUS.DELIVERED) &&
          deliveryStepsReached(ORDER_STATUS.PAID).join(",") ===
            "true,true,false,false" &&
          deliveryStepsReached(ORDER_STATUS.DISPATCHED).join(",") ===
            "true,true,true,false" &&
          deliveryStepsReached(ORDER_STATUS.DELIVERED).join(",") ===
            "true,true,true,true",
        `en=${paidEn} fr=${paidFr} dispatched=${dispatched} delivered=${delivered}`,
      );
    });
  } finally {
    if (shop) {
      await deleteShop(shop);
      const { data: leftover } = await admin
        .from("businesses")
        .select("id, slug")
        .eq("id", shop.businessId)
        .maybeSingle();
      const { data: pilot } = await admin
        .from("businesses")
        .select("id, slug")
        .eq("slug", PILOT_SLUG)
        .maybeSingle();
      console.log(
        `cleanup leftover=${leftover ? leftover.slug : "none"} pilot=${pilot?.slug ?? "MISSING"}`,
      );
      if (leftover) fail("cleanup", "leftover throwaway shop");
      if (pilot?.slug !== PILOT_SLUG) fail("cleanup", "pilot shop missing");
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    const p = results.filter((r) => r.caseId === caseId && r.ok).length;
    const f = results.filter((r) => r.caseId === caseId && !r.ok).length;
    const s = skipped.filter((r) => r.caseId === caseId).length;
    console.log(`CASE ${caseId}: passed=${p} failed=${f} skipped=${s}`);
  }
  console.log(
    `TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`,
  );
  if (failed > 0 || skipped.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
