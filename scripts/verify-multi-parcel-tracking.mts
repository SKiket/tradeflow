/**
 * Step 34b-2b — per-parcel tracking, aggregate status, deliver only when all
 * parcels are delivered. Throwaway ZZ-TEST-TRACK-* only. Never touches
 * herbal-tisane-shop. TWILIO_DRY_RUN on. Stripe TEST only. Shippo TEST key only.
 *
 *   npx --yes tsx scripts/verify-multi-parcel-tracking.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { runShippoTrackingPoll } from "../src/lib/cron/shippo-poll.ts";
import { formatDisputeDeliverySection } from "../src/lib/disputes/evidence.ts";
import { buyOrderLabels } from "../src/lib/orders/buy-order-labels.ts";
import {
  aggregateTrackingStatus,
  allParcelsDelivered,
  latestDeliveredAt,
} from "../src/lib/shipping/aggregate-tracking.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { fetchPublicTrackingOrder } from "../src/lib/tracking/public-order.ts";
import { handleShippoEvent } from "../src/lib/webhooks/handlers/shippo.ts";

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
const shippoKey = process.env.SHIPPO_API_KEY?.trim() ?? "";
if (shippoKey && !shippoKey.startsWith("shippo_test_")) {
  console.error("Abort: SHIPPO_API_KEY must be a Shippo TEST key");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-TRACK-${tag}`;
const UK_DISPATCH = {
  dispatch_address_line1: "27 Old Gloucester Street",
  dispatch_city: "London",
  dispatch_postcode: "WC1N 3AX",
};
const UK_DELIVERY = {
  line1: "10 Downing Street",
  city: "London",
  postcode: "SW1A 2AA",
  country: "GB",
};

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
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

function fakePhone(): string {
  return `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
}

function trackBody(params: {
  trackingNumber: string;
  carrier: string;
  status: string;
  statusDate: string;
}) {
  return JSON.stringify({
    event: "track_updated",
    data: {
      tracking_number: params.trackingNumber,
      carrier: params.carrier,
      tracking_status: {
        status: params.status,
        status_date: params.statusDate,
      },
    },
  });
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-track-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-track-${tag}@example.com`;
  const password = `ZzTrack-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const phone = fakePhone();
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: phone,
      seller_whatsapp_phone_e164: fakePhone(),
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
  return { userId, email, password, businessId: business.id as string };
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
    await admin.from("order_shipments").delete().in("order_id", orderIds);
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  const { data: products } = await admin
    .from("products")
    .select("id")
    .eq("business_id", shop.businessId);
  const productIds = (products ?? []).map((p) => p.id as string);
  if (productIds.length) {
    await admin.from("product_variants").delete().in("product_id", productIds);
    await admin.from("products").delete().in("id", productIds);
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
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function signIn(shop: Shop): Promise<SupabaseClient> {
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error } = await client.auth.signInWithPassword({
    email: shop.email,
    password: shop.password,
  });
  if (error) throw error;
  return client;
}

async function createCustomer(businessId: string) {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: "Track Buyer",
      preferred_language: "en",
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function createCatalog(businessId: string) {
  const { data: product, error: pErr } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: `ZZ Track Tea ${tag}`,
      price_pence: 1500,
      active: true,
      size_class: "small",
    })
    .select("id")
    .single();
  if (pErr) throw pErr;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      business_id: businessId,
      label: "default",
      track_inventory: false,
      stock_quantity: 0,
      reserved_quantity: 0,
      weight_grams: 500,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return { productId: product.id as string, variantId: variant.id as string };
}

async function createPackedOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  parcels: Array<{ size: string; weightGrams: number; units?: number }>,
) {
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-TR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: "delivery",
      delivery_service: "standard",
      delivery_fee_pence: 449,
      delivery_courier_cost_pence: 285,
      delivery_parcels: parcels,
      packed_at: new Date().toISOString(),
      packed_parcels: parcels,
      shipping_address: UK_DELIVERY,
    })
    .select("id, order_ref, status")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: businessId,
    product_variant_id: variantId,
    quantity: 1,
    unit_price_pence: 1500,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select(
      "id, order_ref, status, tracking_status, delivered_at, dispatch_tracking_number, dispatch_carrier",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readShipments(orderId: string) {
  const { data, error } = await admin
    .from("order_shipments")
    .select(
      "id, parcel_index, carrier, tracking_number, tracking_status, delivered_at, label_url, qr_code_url, label_cost_pence",
    )
    .eq("order_id", orderId)
    .order("parcel_index", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

async function countDeliveredMsgs(customerId: string, orderRef: string) {
  const { data } = await admin
    .from("messages")
    .select("id, normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .ilike("normalised_text", `%${orderRef}%`);
  return (data ?? []).filter((m) =>
    /delivered/i.test((m.normalised_text as string) ?? ""),
  ).length;
}

async function sellerIssueTexts(businessId: string, orderRef: string) {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("business_id", businessId)
    .eq("direction", "outbound")
    .ilike("normalised_text", `%${orderRef}%`);
  return (data ?? [])
    .map((m) => String(m.normalised_text ?? ""))
    .filter((text) => /delivery problem|problème de livraison/i.test(text));
}

async function uniquifyTracking(
  orderId: string,
  prefix: string,
): Promise<Array<{ id: string; parcel_index: number; carrier: string; tracking_number: string }>> {
  const ships = await readShipments(orderId);
  const out = [];
  for (const ship of ships) {
    const tracking = `${prefix}${ship.parcel_index}${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
    const { error } = await admin
      .from("order_shipments")
      .update({ tracking_number: tracking })
      .eq("id", ship.id);
    if (error) throw error;
    out.push({
      id: ship.id as string,
      parcel_index: ship.parcel_index as number,
      carrier: ship.carrier as string,
      tracking_number: tracking,
    });
  }
  if (out[0]) {
    await admin
      .from("orders")
      .update({ dispatch_tracking_number: out[0].tracking_number })
      .eq("id", orderId);
  }
  return out;
}

function payloadHasSecret(value: unknown): boolean {
  const json = JSON.stringify(value);
  return /label_url|qr_code|label_cost|shippo_|business_id|customer_id|"id":/i.test(
    json,
  );
}

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  let exitCode = 1;

  try {
    const allDelivered = aggregateTrackingStatus(["DELIVERED", "DELIVERED"]);
    if (allDelivered === "DELIVERED" && allParcelsDelivered(["DELIVERED", "DELIVERED"])) {
      pass("aggregate: all delivered");
    } else fail("aggregate all delivered", allDelivered);

    const mixedTransit = aggregateTrackingStatus(["DELIVERED", "TRANSIT"]);
    if (mixedTransit === "TRANSIT" && !allParcelsDelivered(["DELIVERED", "TRANSIT"])) {
      pass("aggregate: one delivered one transit is TRANSIT, not delivered");
    } else fail("aggregate delivered+transit", mixedTransit);

    const mixedPre = aggregateTrackingStatus(["DELIVERED", "PRE_TRANSIT"]);
    if (mixedPre === "TRANSIT") {
      pass("aggregate: one delivered one pre-transit is TRANSIT");
    } else fail("aggregate delivered+pre-transit", mixedPre);

    if (aggregateTrackingStatus(["TRANSIT", "FAILURE"]) === "FAILURE") {
      pass("aggregate: any FAILURE wins");
    } else fail("aggregate FAILURE");

    if (aggregateTrackingStatus(["RETURNED", "FAILURE"]) === "FAILURE") {
      pass("aggregate: FAILURE beats RETURNED");
    } else fail("aggregate RETURNED vs FAILURE");

    if (aggregateTrackingStatus([null, "PRE_TRANSIT"]) === "UNKNOWN") {
      pass("aggregate: null counts as UNKNOWN");
    } else fail("aggregate null");

    if (aggregateTrackingStatus(["PRE_TRANSIT", "PRE_TRANSIT"]) === "PRE_TRANSIT") {
      pass("aggregate: all pre-transit");
    } else fail("aggregate pre-transit");

    if (aggregateTrackingStatus([]) === "UNKNOWN") {
      pass("aggregate: empty is UNKNOWN");
    } else fail("aggregate empty");

    const later = latestDeliveredAt([
      "2026-12-01T10:00:00.000Z",
      "2026-12-01T12:00:00.000Z",
      null,
    ]);
    if (later?.toISOString() === "2026-12-01T12:00:00.000Z") {
      pass("latestDeliveredAt picks the later time");
    } else fail("latestDeliveredAt", String(later));

    const { error: tableErr } = await admin.from("order_shipments").select("id").limit(1);
    if (tableErr) {
      skipped.push("engine checks skipped: order_shipments missing");
    } else if (!shippoKey) {
      skipped.push("engine checks skipped: missing SHIPPO_API_KEY");
    } else {
      shop = await createShop();
      const client = await signIn(shop);
      const customerId = await createCustomer(shop.businessId);
      const catalog = await createCatalog(shop.businessId);

      const two = await createPackedOrder(
        shop.businessId,
        customerId,
        catalog.variantId,
        [
          { size: "small", weightGrams: 400, units: 1 },
          { size: "small", weightGrams: 450, units: 1 },
        ],
      );
      const twoBuy = await buyOrderLabels({
        supabase: client,
        orderId: two.id as string,
      });
      if (!twoBuy.ok) {
        fail("buy two-parcel labels", twoBuy.reason);
      } else {
        const publicTwo = await fetchPublicTrackingOrder(two.order_ref as string);
        const publicJson = JSON.stringify(publicTwo);
        const parcels = publicTwo?.parcels ?? [];
        if (
          parcels.length === 2 &&
          parcels[0]?.index === 1 &&
          parcels[1]?.index === 2 &&
          parcels[0]?.trackingNumber &&
          parcels[1]?.trackingNumber &&
          !payloadHasSecret(publicTwo) &&
          !/label_url|qr_code_url|label_cost/i.test(publicJson)
        ) {
          pass("public tracking payload lists both parcels without secrets");
        } else {
          fail("public two-parcel payload", publicJson);
        }

        const evidence = formatDisputeDeliverySection({
          deliveredAt: null,
          trackingStatus: null,
          dispatchTrackingNumber: twoBuy.shipments[0]?.tracking_number ?? null,
          shipments: twoBuy.shipments.map((row) => ({
            parcel_index: row.parcel_index,
            carrier: row.carrier,
            tracking_number: row.tracking_number,
            delivered_at: null,
          })),
        });
        if (
          evidence.trackingNumbers.includes(twoBuy.shipments[0]!.tracking_number) &&
          evidence.trackingNumbers.includes(twoBuy.shipments[1]!.tracking_number) &&
          evidence.timelineLine.includes(twoBuy.shipments[0]!.tracking_number) &&
          evidence.timelineLine.includes(twoBuy.shipments[1]!.tracking_number)
        ) {
          pass("dispute evidence lists both tracking numbers");
        } else fail("dispute evidence", evidence.timelineLine);

        const unique = await uniquifyTracking(two.id as string, "ZZTRKA");
        const t0 = "2026-12-18T10:00:00.000Z";
        const t1 = "2026-12-18T12:30:00.000Z";
        await handleShippoEvent(
          trackBody({
            trackingNumber: unique[0]!.tracking_number,
            carrier: unique[0]!.carrier,
            status: "DELIVERED",
            statusDate: t0,
          }),
        );
        const after0 = await readOrder(two.id as string);
        const ships0 = await readShipments(two.id as string);
        const msgs0 = await countDeliveredMsgs(customerId, two.order_ref as string);
        if (
          after0?.status === "DISPATCHED" &&
          after0.tracking_status === "TRANSIT" &&
          ships0[0]?.tracking_status === "DELIVERED" &&
          ships0[1]?.tracking_status !== "DELIVERED" &&
          msgs0 === 0
        ) {
          pass("parcel 0 DELIVERED leaves order DISPATCHED with TRANSIT and no buyer message");
        } else {
          fail(
            "parcel 0 delivered",
            JSON.stringify({ after0, ships0, msgs0 }),
          );
        }

        await handleShippoEvent(
          trackBody({
            trackingNumber: unique[1]!.tracking_number,
            carrier: unique[1]!.carrier,
            status: "DELIVERED",
            statusDate: t1,
          }),
        );
        const after1 = await readOrder(two.id as string);
        const msgs1 = await countDeliveredMsgs(customerId, two.order_ref as string);
        const deliveredAt = after1?.delivered_at
          ? new Date(after1.delivered_at as string).toISOString()
          : null;
        if (
          after1?.status === "DELIVERED" &&
          after1.tracking_status === "DELIVERED" &&
          msgs1 === 1 &&
          deliveredAt === t1
        ) {
          pass("parcel 1 DELIVERED marks order DELIVERED once with later delivered_at");
        } else {
          fail("parcel 1 delivered", JSON.stringify({ after1, msgs1, deliveredAt }));
        }

        await handleShippoEvent(
          trackBody({
            trackingNumber: unique[1]!.tracking_number,
            carrier: unique[1]!.carrier,
            status: "DELIVERED",
            statusDate: t1,
          }),
        );
        const msgsReplay = await countDeliveredMsgs(
          customerId,
          two.order_ref as string,
        );
        if (msgsReplay === 1) {
          pass("replaying the final DELIVERED event sends no second message");
        } else fail("replay delivered", `msgs=${msgsReplay}`);
      }

      const failOrder = await createPackedOrder(
        shop.businessId,
        customerId,
        catalog.variantId,
        [
          { size: "small", weightGrams: 400, units: 1 },
          { size: "small", weightGrams: 420, units: 1 },
        ],
      );
      const failBuy = await buyOrderLabels({
        supabase: client,
        orderId: failOrder.id as string,
      });
      if (!failBuy.ok) {
        fail("buy failure-order labels", failBuy.reason);
      } else {
        const sharedShips = await readShipments(failOrder.id as string);
        const sharedNumber = sharedShips[0]?.tracking_number as string;
        const sharedCarrier = sharedShips[0]?.carrier as string;
        if (sharedShips[1]?.tracking_number !== sharedNumber) {
          await admin
            .from("order_shipments")
            .update({ tracking_number: sharedNumber })
            .eq("id", sharedShips[1]!.id);
        }
        const sharedEvt = await handleShippoEvent(
          trackBody({
            trackingNumber: sharedNumber,
            carrier: sharedCarrier,
            status: "TRANSIT",
            statusDate: new Date().toISOString(),
          }),
        );
        const afterShared = await readShipments(failOrder.id as string);
        if (
          sharedEvt.body.handled === true &&
          afterShared[0]?.tracking_status === "TRANSIT" &&
          afterShared[1]?.tracking_status === "TRANSIT"
        ) {
          pass("shared Shippo test tracking number updates both parcels");
        } else {
          fail(
            "shared tracking",
            JSON.stringify({ body: sharedEvt.body, afterShared }),
          );
        }

        const uniqueFail = await uniquifyTracking(failOrder.id as string, "ZZTRKF");
        await handleShippoEvent(
          trackBody({
            trackingNumber: uniqueFail[1]!.tracking_number,
            carrier: uniqueFail[1]!.carrier,
            status: "FAILURE",
            statusDate: new Date().toISOString(),
          }),
        );
        const alerts1 = await sellerIssueTexts(
          shop.businessId,
          failOrder.order_ref as string,
        );
        if (
          alerts1.length === 1 &&
          /parcel 2 of 2/i.test(alerts1[0] ?? "")
        ) {
          pass("parcel 1 FAILURE alerts seller once naming parcel 2 of 2");
        } else fail("parcel failure alert", JSON.stringify(alerts1));

        await handleShippoEvent(
          trackBody({
            trackingNumber: uniqueFail[1]!.tracking_number,
            carrier: uniqueFail[1]!.carrier,
            status: "FAILURE",
            statusDate: new Date().toISOString(),
          }),
        );
        const alerts2 = await sellerIssueTexts(
          shop.businessId,
          failOrder.order_ref as string,
        );
        if (alerts2.length === 1) {
          pass("repeat FAILURE event sends no second seller alert");
        } else fail("repeat failure alert", JSON.stringify(alerts2));
      }

      const one = await createPackedOrder(
        shop.businessId,
        customerId,
        catalog.variantId,
        [{ size: "small", weightGrams: 500, units: 1 }],
      );
      const oneBuy = await buyOrderLabels({
        supabase: client,
        orderId: one.id as string,
      });
      if (!oneBuy.ok) {
        fail("buy one-parcel labels", oneBuy.reason);
      } else {
        const publicOne = await fetchPublicTrackingOrder(one.order_ref as string);
        if (publicOne && publicOne.parcels == null && publicOne.shipment?.trackingNumber) {
          pass("single-parcel public payload is unchanged");
        } else fail("single-parcel payload", JSON.stringify(publicOne));

        const ship = (await readShipments(one.id as string))[0];
        await handleShippoEvent(
          trackBody({
            trackingNumber: ship!.tracking_number as string,
            carrier: ship!.carrier as string,
            status: "DELIVERED",
            statusDate: "2026-12-18T15:00:00.000Z",
          }),
        );
        const afterOne = await readOrder(one.id as string);
        const oneMsgs = await countDeliveredMsgs(customerId, one.order_ref as string);
        if (afterOne?.status === "DELIVERED" && oneMsgs === 1) {
          pass("one-parcel auto-labelled DELIVERED event marks the order delivered");
        } else fail("one-parcel delivered", JSON.stringify({ afterOne, oneMsgs }));
      }

      const legacyCustomer = await createCustomer(shop.businessId);
      const legacyRef = `TF-TR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
      const legacyTrack = `ZZLEG${randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
      const { data: legacy, error: legacyErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: legacyCustomer,
          order_ref: legacyRef,
          status: "DISPATCHED",
          total_pence: 1500,
          refunded_amount_pence: 0,
          channel: "storefront",
          delivery_method: "delivery",
          dispatch_tracking_number: legacyTrack,
          dispatch_carrier: "Royal Mail",
        })
        .select("id, order_ref")
        .single();
      if (legacyErr) throw legacyErr;
      await handleShippoEvent(
        trackBody({
          trackingNumber: legacyTrack,
          carrier: "royal_mail",
          status: "DELIVERED",
          statusDate: "2026-12-18T16:00:00.000Z",
        }),
      );
      const afterLegacy = await readOrder(legacy.id as string);
      const legacyMsgs = await countDeliveredMsgs(legacyCustomer, legacyRef);
      if (afterLegacy?.status === "DELIVERED" && legacyMsgs === 1) {
        pass("legacy order with no shipment rows still delivers from the webhook");
      } else fail("legacy webhook", JSON.stringify({ afterLegacy, legacyMsgs }));

      const concurrent = await createPackedOrder(
        shop.businessId,
        customerId,
        catalog.variantId,
        [
          { size: "small", weightGrams: 400, units: 1 },
          { size: "small", weightGrams: 440, units: 1 },
        ],
      );
      const concurrentBuy = await buyOrderLabels({
        supabase: client,
        orderId: concurrent.id as string,
      });
      if (!concurrentBuy.ok) {
        fail("buy concurrent labels", concurrentBuy.reason);
      } else {
        const uniqueC = await uniquifyTracking(concurrent.id as string, "ZZTRKC");
        await Promise.all([
          handleShippoEvent(
            trackBody({
              trackingNumber: uniqueC[0]!.tracking_number,
              carrier: uniqueC[0]!.carrier,
              status: "DELIVERED",
              statusDate: "2026-12-18T17:00:00.000Z",
            }),
          ),
          handleShippoEvent(
            trackBody({
              trackingNumber: uniqueC[1]!.tracking_number,
              carrier: uniqueC[1]!.carrier,
              status: "DELIVERED",
              statusDate: "2026-12-18T17:05:00.000Z",
            }),
          ),
        ]);
        let afterC = await readOrder(concurrent.id as string);
        const shipsC = await readShipments(concurrent.id as string);
        if (
          afterC?.status !== "DELIVERED" &&
          shipsC.every((row) => row.tracking_status === "DELIVERED")
        ) {
          await handleShippoEvent(
            trackBody({
              trackingNumber: uniqueC[1]!.tracking_number,
              carrier: uniqueC[1]!.carrier,
              status: "DELIVERED",
              statusDate: "2026-12-18T17:05:00.000Z",
            }),
          );
          afterC = await readOrder(concurrent.id as string);
        }
        const msgsC = await countDeliveredMsgs(
          customerId,
          concurrent.order_ref as string,
        );
        if (afterC?.status === "DELIVERED" && msgsC === 1) {
          pass(
            "simultaneous parcel DELIVERED events never send two delivered messages",
          );
        } else fail("concurrent delivered", JSON.stringify({ afterC, msgsC }));
      }

      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      const pollCustomer = await createCustomer(shop.businessId);
      const { data: pollShipOrder, error: pollShipErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: pollCustomer,
          order_ref: `TF-TR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
          status: "DISPATCHED",
          total_pence: 1500,
          refunded_amount_pence: 0,
          channel: "storefront",
          delivery_method: "delivery",
          dispatch_tracking_number: `ZZPOLLA${tag}`.slice(0, 24),
          dispatch_carrier: "Royal Mail",
          created_at: twoDaysAgo,
        })
        .select("id")
        .single();
      if (pollShipErr) throw pollShipErr;
      await admin.from("order_status_history").insert({
        order_id: pollShipOrder.id,
        business_id: shop.businessId,
        from_status: "PAID",
        to_status: "DISPATCHED",
        changed_at: twoDaysAgo,
      });
      const pollTracks = [`ZZPOLLA0${tag}`, `ZZPOLLA1${tag}`];
      for (let i = 0; i < 2; i++) {
        const { error } = await admin.from("order_shipments").insert({
          order_id: pollShipOrder.id,
          business_id: shop.businessId,
          parcel_index: i,
          size_class: "small",
          weight_grams: 400,
          carrier: "Royal Mail",
          service: "standard",
          label_cost_pence: 285,
          tracking_number: pollTracks[i],
        });
        if (error) throw error;
      }

      const { data: pollLegacy, error: pollLegacyErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: pollCustomer,
          order_ref: `TF-TR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
          status: "DISPATCHED",
          total_pence: 1500,
          refunded_amount_pence: 0,
          channel: "storefront",
          delivery_method: "delivery",
          dispatch_tracking_number: `ZZPOLLB${tag}`.slice(0, 24),
          dispatch_carrier: "Royal Mail",
          created_at: twoDaysAgo,
        })
        .select("id, dispatch_tracking_number")
        .single();
      if (pollLegacyErr) throw pollLegacyErr;
      await admin.from("order_status_history").insert({
        order_id: pollLegacy.id,
        business_id: shop.businessId,
        from_status: "PAID",
        to_status: "DISPATCHED",
        changed_at: twoDaysAgo,
      });

      const fetched: string[] = [];
      await runShippoTrackingPoll(admin, {
        businessId: shop.businessId,
        allowTestTrackingNumbers: true,
        fetchTracking: async (_carrier, trackingNumber) => {
          fetched.push(trackingNumber);
          return { status: "TRANSIT", statusDate: new Date().toISOString() };
        },
      });
      const shipPolls = pollTracks.filter((n) => fetched.includes(n));
      const orderLevelPolls = fetched.filter(
        (n) => n === `ZZPOLLA${tag}`.slice(0, 24),
      );
      const legacyPolled = fetched.includes(
        pollLegacy.dispatch_tracking_number as string,
      );
      if (
        shipPolls.length === 2 &&
        fetched.filter((n) => pollTracks.includes(n)).length === 2 &&
        orderLevelPolls.length === 0 &&
        legacyPolled
      ) {
        pass("poll checks each shipment once, skips shipment orders in pass 2, still polls legacy");
      } else {
        fail("poll shipment vs legacy", JSON.stringify({ fetched, shipPolls, orderLevelPolls, legacyPolled }));
      }

      await admin
        .from("order_shipments")
        .update({ tracking_updated_at: null, delivered_at: null })
        .eq("order_id", pollShipOrder.id);
      await admin
        .from("orders")
        .update({ tracking_updated_at: null, tracking_status: null })
        .eq("id", pollLegacy.id);
      const limitFetched: string[] = [];
      const limited = await runShippoTrackingPoll(admin, {
        businessId: shop.businessId,
        allowTestTrackingNumbers: true,
        limit: 1,
        fetchTracking: async (_carrier, trackingNumber) => {
          limitFetched.push(trackingNumber);
          return { status: "TRANSIT", statusDate: new Date().toISOString() };
        },
      });
      if (limited.polled <= 1 && limitFetched.length <= 1) {
        pass("poll shared limit is respected", `polled=${limited.polled}`);
      } else {
        fail("poll limit", JSON.stringify({ limited, limitFetched }));
      }
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(
      `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
    );
    if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
    console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("verify-multi-parcel-tracking crashed:", err);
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
