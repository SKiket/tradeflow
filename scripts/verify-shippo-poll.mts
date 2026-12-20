/**
 * Step 29b — Shippo backup poll (mocked Shippo client, no network).
 * Throwaway ZZ-TEST-POLL-* only. Never touches herbal-tisane-shop.
 *
 *   npx --yes tsx scripts/verify-shippo-poll.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";

import { POST as shippoPollPost } from "../src/app/api/cron/shippo-poll/route.ts";
import {
  clearLastTwilioRequest,
  setTwilioPosterForTests,
} from "../src/lib/channels/send/twilio-whatsapp.ts";
import { runShippoTrackingPoll } from "../src/lib/cron/shippo-poll.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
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

const PILOT_SLUG = "herbal-tisane-shop";
const admin = createAdminClient();
const results: Array<{ ok: boolean; name: string; detail: string }> = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const SLUG = `zz-test-poll-${tag}`;
const NAME = `ZZ-TEST-POLL-${tag}`;

type Shop = { userId: string; business: { id: string; slug: string } };

async function createShop(): Promise<Shop> {
  if (SLUG === PILOT_SLUG || SLUG.startsWith("ek-pousser")) {
    throw new Error("refusing pilot");
  }
  const email = `zz-poll-${tag}@example.com`;
  const password = `ZzPoll-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug: SLUG,
      stripe_subscription_status: "active",
      stripe_charges_enabled: true,
      whatsapp_phone_e164: phone,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return { userId, business };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.business.id);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.business.id);
  const customerIds = (customers ?? []).map((c) => c.id as string);
  if (customerIds.length) {
    await admin.from("messages").delete().in("customer_id", customerIds);
    await admin.from("customers").delete().in("id", customerIds);
  }
  await admin.from("businesses").delete().eq("id", shop.business.id);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createOrder(
  businessId: string,
  opts: {
    status?: string;
    trackingStatus?: string | null;
    trackingUpdatedAt?: string | null;
    dispatchedAt: string;
    trackingNumber?: string;
  },
) {
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({ business_id: businessId, phone_e164: phone })
    .select("id")
    .single();
  if (cErr) throw cErr;

  const orderRef = `TF-POLL${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const trackingNumber =
    opts.trackingNumber ?? `ZZPOLL${randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
  const { data: order, error: oErr } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customer.id,
      order_ref: orderRef,
      status: opts.status ?? "DISPATCHED",
      total_pence: 1800,
      refunded_amount_pence: 0,
      channel: "storefront",
      dispatch_tracking_number: trackingNumber,
      dispatch_carrier: "Royal Mail",
      tracking_status: opts.trackingStatus ?? null,
      tracking_updated_at: opts.trackingUpdatedAt ?? null,
      created_at: opts.dispatchedAt,
    })
    .select("id, order_ref, status, tracking_status, tracking_updated_at")
    .single();
  if (oErr) throw oErr;

  await admin.from("order_status_history").insert({
    order_id: order.id,
    business_id: businessId,
    from_status: "PAID",
    to_status: "DISPATCHED",
    changed_at: opts.dispatchedAt,
  });

  return { ...order, trackingNumber, customerId: customer.id as string };
}

async function loadOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select("id, status, tracking_status, tracking_updated_at, order_ref")
    .eq("id", orderId)
    .single();
  if (error) throw error;
  return data;
}

async function snapshotHeartbeat(job: string) {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .eq("job_name", job)
    .maybeSingle();
  if (error) throw error;
  return (data as Record<string, unknown> | null) ?? null;
}

async function restoreHeartbeat(
  job: string,
  snap: Record<string, unknown> | null,
) {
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

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  let heartbeatBefore: Record<string, unknown> | null = null;
  let heartbeatCaptured = false;
  const twilioCalls: Array<Record<string, unknown>> = [];
  setTwilioPosterForTests(async (payload) => {
    twilioCalls.push(payload as Record<string, unknown>);
    return { sid: `HXPOLL${randomUUID().replace(/-/g, "").slice(0, 24)}` };
  });
  clearLastTwilioRequest();

  try {
    heartbeatBefore = await snapshotHeartbeat("shippo-poll");
    heartbeatCaptured = true;
    shop = await createShop();
    console.log(`Shop ${shop.business.slug}`);

    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    // (a) TRANSIT stored
    {
      const orderA = await createOrder(shop.business.id, {
        dispatchedAt: twoDaysAgo,
        trackingStatus: null,
      });
      await runShippoTrackingPoll(admin, {
        businessId: shop.business.id,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_carrier, trackingNumber) => {
          if (trackingNumber !== orderA.trackingNumber) {
            throw new Error(`unexpected track ${trackingNumber}`);
          }
          return {
            status: "TRANSIT",
            statusDate: new Date().toISOString(),
          };
        },
      });
      const after = await loadOrder(orderA.id);
      if (
        after.status === "DISPATCHED" &&
        after.tracking_status === "TRANSIT" &&
        after.tracking_updated_at
      ) {
        pass("(a) dispatched 2d ago, mock TRANSIT → stored");
      } else {
        fail(
          "(a) dispatched 2d ago, mock TRANSIT → stored",
          `status=${after.status} tracking=${after.tracking_status}`,
        );
      }
    }

    // (b) DELIVERED + buyer message
    {
      const orderB = await createOrder(shop.business.id, {
        dispatchedAt: twoDaysAgo,
        trackingStatus: null,
      });
      twilioCalls.length = 0;
      await runShippoTrackingPoll(admin, {
        businessId: shop.business.id,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_carrier, trackingNumber) => {
          if (trackingNumber !== orderB.trackingNumber) {
            // Fresh tracking_updated_at on (a) excludes it; ignore any other.
            return { status: "UNKNOWN", statusDate: null };
          }
          return {
            status: "DELIVERED",
            statusDate: new Date().toISOString(),
          };
        },
      });
      const after = await loadOrder(orderB.id);
      const { count: msgCount } = await admin
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("customer_id", orderB.customerId)
        .eq("direction", "outbound");
      const notified = (msgCount ?? 0) >= 1 || twilioCalls.length >= 1;
      if (
        after.status === "DELIVERED" &&
        after.tracking_status === "DELIVERED" &&
        notified
      ) {
        pass("(b) mock DELIVERED → order Delivered + buyer message");
      } else {
        fail(
          "(b) mock DELIVERED → order Delivered + buyer message",
          `status=${after.status} tracking=${after.tracking_status} msgs=${msgCount} twilio=${twilioCalls.length}`,
        );
      }
    }

    // (c) too recent to poll
    {
      const orderC = await createOrder(shop.business.id, {
        dispatchedAt: oneHourAgo,
        trackingStatus: null,
      });
      const before = await loadOrder(orderC.id);
      let polledC = false;
      await runShippoTrackingPoll(admin, {
        businessId: shop.business.id,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_c, trackingNumber) => {
          if (trackingNumber === orderC.trackingNumber) {
            polledC = true;
            throw new Error("must not poll recent order");
          }
          return { status: "UNKNOWN", statusDate: null };
        },
      });
      const after = await loadOrder(orderC.id);
      if (
        !polledC &&
        after.tracking_status === before.tracking_status &&
        after.tracking_updated_at === before.tracking_updated_at
      ) {
        pass("(c) dispatched 1 hour ago → not polled");
      } else {
        fail("(c) dispatched 1 hour ago → not polled", `polled=${polledC}`);
      }
    }

    // (d) tracking_updated_at fresh → not polled
    {
      const orderD = await createOrder(shop.business.id, {
        dispatchedAt: twoDaysAgo,
        trackingStatus: "PRE_TRANSIT",
        trackingUpdatedAt: oneHourAgo,
      });
      const before = await loadOrder(orderD.id);
      let polledD = false;
      await runShippoTrackingPoll(admin, {
        businessId: shop.business.id,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_c, trackingNumber) => {
          if (trackingNumber === orderD.trackingNumber) {
            polledD = true;
            throw new Error("must not poll freshly updated order");
          }
          return { status: "UNKNOWN", statusDate: null };
        },
      });
      const after = await loadOrder(orderD.id);
      if (
        !polledD &&
        after.tracking_status === "PRE_TRANSIT" &&
        after.tracking_updated_at === before.tracking_updated_at
      ) {
        pass("(d) tracking_updated_at 1 hour ago → not polled");
      } else {
        fail(
          "(d) tracking_updated_at 1 hour ago → not polled",
          `polled=${polledD} tracking=${after.tracking_status}`,
        );
      }
    }

    // (e) one throw, others still processed
    {
      const orderEThrow = await createOrder(shop.business.id, {
        dispatchedAt: twoDaysAgo,
        trackingStatus: null,
      });
      const orderEOk = await createOrder(shop.business.id, {
        dispatchedAt: twoDaysAgo,
        trackingStatus: null,
      });
      await runShippoTrackingPoll(admin, {
        businessId: shop.business.id,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_c, trackingNumber) => {
          if (trackingNumber === orderEThrow.trackingNumber) {
            throw new Error("simulated shippo failure");
          }
          if (trackingNumber === orderEOk.trackingNumber) {
            return { status: "TRANSIT", statusDate: new Date().toISOString() };
          }
          return { status: "UNKNOWN", statusDate: null };
        },
      });
      const afterThrow = await loadOrder(orderEThrow.id);
      const afterOk = await loadOrder(orderEOk.id);
      if (
        afterThrow.tracking_status == null &&
        afterOk.tracking_status === "TRANSIT"
      ) {
        pass("(e) mock throws for one order → others still processed");
      } else {
        fail(
          "(e) mock throws for one order → others still processed",
          `throw=${afterThrow.tracking_status} ok=${afterOk.tracking_status}`,
        );
      }
    }

    // (f) wrong / missing CRON secret → 401
    {
      const missing = await shippoPollPost(
        new NextRequest("http://localhost/api/cron/shippo-poll", {
          method: "POST",
        }),
      );
      const wrong = await shippoPollPost(
        new NextRequest("http://localhost/api/cron/shippo-poll", {
          method: "POST",
          headers: { "x-cron-secret": "definitely-not-the-secret" },
        }),
      );
      if (missing.status === 401 && wrong.status === 401) {
        pass("(f) wrong or missing CRON secret → 401");
      } else {
        fail(
          "(f) wrong or missing CRON secret → 401",
          `missing=${missing.status} wrong=${wrong.status}`,
        );
      }
    }

    // (g) already DELIVERED → not polled
    {
      const orderG = await createOrder(shop.business.id, {
        status: "DELIVERED",
        dispatchedAt: twoDaysAgo,
        trackingStatus: "DELIVERED",
        trackingUpdatedAt: twoDaysAgo,
      });
      await admin.from("order_status_history").insert({
        order_id: orderG.id,
        business_id: shop.business.id,
        from_status: "DISPATCHED",
        to_status: "DELIVERED",
        changed_at: twoDaysAgo,
      });
      const before = await loadOrder(orderG.id);
      let polledG = false;
      await runShippoTrackingPoll(admin, {
        businessId: shop.business.id,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_c, trackingNumber) => {
          if (trackingNumber === orderG.trackingNumber) {
            polledG = true;
            throw new Error("must not poll delivered order");
          }
          return { status: "TRANSIT", statusDate: new Date().toISOString() };
        },
      });
      const after = await loadOrder(orderG.id);
      if (
        !polledG &&
        after.status === "DELIVERED" &&
        after.tracking_status === before.tracking_status
      ) {
        pass("(g) already DELIVERED order → not polled");
      } else {
        fail(
          "(g) already DELIVERED order → not polled",
          `polled=${polledG} status=${after.status}`,
        );
      }
    }
  } finally {
    if (heartbeatCaptured) {
      try {
        await restoreHeartbeat("shippo-poll", heartbeatBefore);
      } catch (e) {
        console.error(
          "heartbeat restore failed",
          e instanceof Error ? e.message : e,
        );
      }
    }
    if (shop) {
      await deleteShop(shop);
      console.log(`cleaned up ${shop.business.slug}`);
    }
    setTwilioPosterForTests(null);
  }

  console.log("\n======== assertion table ========");
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} | ${r.name}${r.detail ? ` | ${r.detail}` : ""}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\n${results.length - failed}/${results.length} passed in ${Date.now() - started}ms`,
  );
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
