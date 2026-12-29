/**
 * Step 34b-2a — per-parcel shipments + courier rule + label engine.
 * Throwaway ZZ-TEST-LABEL-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Shippo TEST key only.
 * Pure checks always; DB/Shippo checks skip until
 * 20261220180000_order_shipments.sql is applied.
 *
 *   npx --yes tsx scripts/verify-buy-order-labels.mts
 */
import "./lib/templates-enabled.mts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  buyOrderLabels,
  quotedCourierCostsForParcels,
} from "../src/lib/orders/buy-order-labels.ts";
import {
  buildDispatchMessage,
  dispatchOrder,
} from "../src/lib/orders/dispatch-order.ts";
import { quoteShippingRates } from "../src/lib/orders/shipping-rates.ts";
import {
  chooseRate,
  poundsToPence,
} from "../src/lib/shipping/courier-rule.ts";
import { purchaseLabel } from "../src/lib/shippo/client.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { loadTrackingToken } from "../src/lib/tracking/token.ts";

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
const NAME = `ZZ-TEST-LABEL-${tag}`;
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

let fakePhoneSeq = 0;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-label-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-label-${tag}-${suffix}@example.com`;
  const password = `ZzLabel-${tag}!aA1`;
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

async function tablesReady(): Promise<boolean> {
  const { error } = await admin.from("order_shipments").select("id").limit(1);
  if (error) {
    console.warn("DB order_shipments missing — apply migration.", error.message);
    return false;
  }
  const { error: packedErr } = await admin
    .from("orders")
    .select("packed_at, packed_parcels")
    .limit(1);
  if (packedErr) {
    console.warn("DB packed columns missing.", packedErr.message);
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
      name: "Label Buyer",
      preferred_language: "en",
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
      name: `ZZ Label Tea ${tag}`,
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

async function createOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  opts: {
    status?: string;
    deliveryMethod?: string | null;
    packed?: boolean;
    parcels?: Array<{ size: string; weightGrams: number; units?: number }>;
    service?: string;
  } = {},
) {
  const parcels = opts.parcels ?? [{ size: "small", weightGrams: 500, units: 1 }];
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-LB${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: opts.status ?? "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.deliveryMethod ?? "delivery",
      delivery_service: opts.service ?? "standard",
      delivery_fee_pence: opts.deliveryMethod === "collect" ? 0 : 449,
      delivery_courier_cost_pence: opts.deliveryMethod === "collect" ? 0 : 285,
      delivery_parcels: opts.deliveryMethod === "collect" ? null : parcels,
      packed_at: opts.packed ? new Date().toISOString() : null,
      packed_parcels: opts.packed ? parcels : null,
      shipping_address: opts.deliveryMethod === "collect" ? null : UK_DELIVERY,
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
      "id, order_ref, status, dispatch_tracking_number, dispatch_carrier, dispatch_label_url, shippo_shipment_id, shippo_transaction_id",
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
      "id, parcel_index, tracking_number, carrier, label_url, shippo_shipment_id, shippo_transaction_id",
    )
    .eq("order_id", orderId)
    .order("parcel_index", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

async function lastDispatchMessage(customerId: string, orderRef: string) {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .ilike("normalised_text", `%${orderRef}%`)
    .order("created_at", { ascending: false })
    .limit(1);
  return (data?.[0]?.normalised_text as string | undefined) ?? "";
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 1;

  try {
    const standard = chooseRate({
      rates: [
        { carrier: "USPS", amount: "1.00", estimatedDays: 2 },
        { carrier: "DPD UK", amount: "4.20", estimatedDays: 2 },
        { carrier: "Evri", amount: "3.10", estimatedDays: 3 },
        { carrier: "Royal Mail", amount: "2.90", estimatedDays: 4 },
      ],
      service: "standard",
      quotedCourierCostPence: 285,
    });
    if (standard.ok && standard.rate.carrier === "Evri") {
      pass("standard picks cheapest allowed carrier within 3 days");
    } else fail("standard cheapest", JSON.stringify(standard));

    const nextDay = chooseRate({
      rates: [
        { carrier: "DPD UK", amount: "6.50", estimatedDays: null },
        { carrier: "Evri", amount: "5.10", estimatedDays: 2 },
        { carrier: "DPD UK", amount: "6.03", estimatedDays: 1 },
        { carrier: "Evri", amount: "7.00", estimatedDays: 1 },
      ],
      service: "next_day",
      quotedCourierCostPence: 603,
    });
    if (nextDay.ok && nextDay.rate.amount === "6.03") {
      pass("next_day requires estimatedDays <= 1 and picks cheapest");
    } else fail("next_day choose", JSON.stringify(nextDay));

    const over = chooseRate({
      rates: [{ carrier: "DPD UK", amount: "4.36", estimatedDays: 2 }],
      service: "standard",
      quotedCourierCostPence: 285,
    });
    const exact = chooseRate({
      rates: [{ carrier: "DPD UK", amount: "4.35", estimatedDays: 2 }],
      service: "standard",
      quotedCourierCostPence: 285,
    });
    if (!over.ok && over.reason === "label_cost_too_high" && exact.ok) {
      pass("margin guard: quoted+150 accepted, quoted+151 rejected");
    } else fail("margin guard", JSON.stringify({ over, exact }));

    const none = chooseRate({
      rates: [{ carrier: "USPS", amount: "1.00", estimatedDays: 1 }],
      service: "standard",
      quotedCourierCostPence: 285,
    });
    const tie = chooseRate({
      rates: [
        { carrier: "Evri", amount: "3.10", estimatedDays: 3 },
        { carrier: "DPD UK", amount: "3.10", estimatedDays: 2 },
        { carrier: "Hermes UK", amount: "3.10", estimatedDays: 2 },
      ],
      service: "standard",
      quotedCourierCostPence: 285,
    });
    if (
      !none.ok &&
      none.reason === "no_suitable_service" &&
      tie.ok &&
      tie.rate.carrier === "DPD UK"
    ) {
      pass("no eligible rate and stable tie-break");
    } else fail("no eligible / tie", JSON.stringify({ none, tie }));

    if (
      poundsToPence("6.03") === 603 &&
      poundsToPence("0.10") === 10 &&
      poundsToPence("12") === 1200
    ) {
      pass('pence conversion of "6.03", "0.10", "12"');
    } else {
      fail(
        "pence conversion",
        JSON.stringify({
          a: poundsToPence("6.03"),
          b: poundsToPence("0.10"),
          c: poundsToPence("12"),
        }),
      );
    }

    const derived = quotedCourierCostsForParcels({
      packedParcels: [
        { size: "small", weightGrams: 500 },
        { size: "medium", weightGrams: 800 },
      ],
      quotedParcels: [
        { size: "small", weightGrams: 500, units: 1 },
        { size: "medium", weightGrams: 800, units: 1 },
      ],
      service: "standard",
      orderCourierCostPence: 870,
    });
    if (derived[0] === 285 && derived[1] === 585) {
      pass("per-parcel quoted courier cost from delivery_parcels rates");
    } else fail("quoted courier helper", JSON.stringify(derived));

    if (!(await tablesReady())) {
      skipped.push(
        "DB/Shippo engine checks skipped until 20261220180000_order_shipments.sql is applied",
      );
    } else if (!shippoKey) {
      skipped.push("Shippo engine checks skipped: missing SHIPPO_API_KEY");
    } else {
      const shopA = await createShop("a");
      const shopB = await createShop("b");
      shops.push(shopA, shopB);
      const clientA = await signIn(shopA);
      const customerA = await createCustomer(shopA.businessId);
      const customerB = await createCustomer(shopB.businessId);
      const catalogA = await createCatalog(shopA.businessId);
      const catalogB = await createCatalog(shopB.businessId);

      const single = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true },
      );
      const singleBuy = await buyOrderLabels({
        supabase: clientA,
        orderId: single.id as string,
      });
      const singleShip = await readShipments(single.id as string);
      const singleOrder = await readOrder(single.id as string);
      const singleMsg = await lastDispatchMessage(
        customerA,
        single.order_ref as string,
      );
      const expectedSingle = buildDispatchMessage(
        single.order_ref as string,
        await loadTrackingToken(admin, single.id as string),
        [`• 1× ZZ Label Tea ${tag} (default)`],
        singleShip[0]?.tracking_number as string,
        singleShip[0]?.carrier as string,
        "en",
      );
      if (
        singleBuy.ok &&
        singleShip.length === 1 &&
        singleShip[0]?.parcel_index === 0 &&
        singleOrder?.status === "DISPATCHED" &&
        singleOrder.dispatch_tracking_number === singleShip[0]?.tracking_number &&
        singleOrder.dispatch_carrier === singleShip[0]?.carrier &&
        singleMsg === expectedSingle &&
        !/Parcel 1 of/.test(singleMsg)
      ) {
        pass("single-parcel packed order labelled and dispatched");
      } else {
        fail(
          "single parcel engine",
          JSON.stringify({ singleBuy, singleShip, singleOrder, singleMsg, expectedSingle }),
        );
      }

      const two = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        {
          packed: true,
          parcels: [
            { size: "small", weightGrams: 400, units: 1 },
            { size: "small", weightGrams: 450, units: 1 },
          ],
        },
      );
      const twoBuy = await buyOrderLabels({
        supabase: clientA,
        orderId: two.id as string,
      });
      const twoShip = await readShipments(two.id as string);
      const twoOrder = await readOrder(two.id as string);
      const twoMsg = await lastDispatchMessage(customerA, two.order_ref as string);
      if (
        twoBuy.ok &&
        twoShip.length === 2 &&
        twoShip[0]?.parcel_index === 0 &&
        twoShip[1]?.parcel_index === 1 &&
        twoOrder?.status === "DISPATCHED" &&
        twoOrder.dispatch_tracking_number === twoShip[0]?.tracking_number &&
        twoMsg.includes("Parcel 1 of 2:") &&
        twoMsg.includes("Parcel 2 of 2:")
      ) {
        pass("two-parcel packed order labelled and dispatched");
      } else {
        fail("two parcel engine", JSON.stringify({ twoBuy, twoShip, twoOrder, twoMsg }));
      }

      const again = await buyOrderLabels({
        supabase: clientA,
        orderId: two.id as string,
      });
      const twoShipAgain = await readShipments(two.id as string);
      if (again.ok && twoShipAgain.length === 2) {
        pass("second buyOrderLabels on a dispatched order is a no-op");
      } else fail("dispatched noop", JSON.stringify({ again, twoShipAgain }));

      const partial = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        {
          packed: true,
          parcels: [
            { size: "small", weightGrams: 400, units: 1 },
            { size: "small", weightGrams: 420, units: 1 },
          ],
        },
      );
      let purchaseCalls = 0;
      const firstTry = await buyOrderLabels({
        supabase: clientA,
        orderId: partial.id as string,
        deps: {
          purchaseLabel: async (rateId, options) => {
            purchaseCalls += 1;
            if (purchaseCalls === 2) {
              throw new Error("simulated parcel 2 failure");
            }
            return purchaseLabel(rateId, options);
          },
        },
      });
      const afterFail = await readOrder(partial.id as string);
      const failShips = await readShipments(partial.id as string);
      if (
        !firstTry.ok &&
        firstTry.bought === 1 &&
        firstTry.total === 2 &&
        firstTry.failedIndex === 1 &&
        afterFail?.status === "PAID" &&
        failShips.length === 1 &&
        failShips[0]?.parcel_index === 0
      ) {
        pass("parcel 2 failure keeps shipment 0 and leaves order PAID");
      } else {
        fail("partial failure", JSON.stringify({ firstTry, afterFail, failShips }));
      }

      const retry = await buyOrderLabels({
        supabase: clientA,
        orderId: partial.id as string,
      });
      const retryShips = await readShipments(partial.id as string);
      const retryOrder = await readOrder(partial.id as string);
      if (
        retry.ok &&
        retryShips.length === 2 &&
        retryShips[0]?.id === failShips[0]?.id &&
        retryOrder?.status === "DISPATCHED"
      ) {
        pass("retry buys only the missing parcel");
      } else fail("retry missing parcel", JSON.stringify({ retry, retryShips, retryOrder }));

      const unpacked = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: false },
      );
      const unpackedBuy = await buyOrderLabels({
        supabase: clientA,
        orderId: unpacked.id as string,
      });
      if (!unpackedBuy.ok && /packed/i.test(unpackedBuy.reason)) {
        pass("unpacked order rejected", unpackedBuy.reason);
      } else fail("unpacked reject", JSON.stringify(unpackedBuy));

      const collect = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true, deliveryMethod: "collect" },
      );
      const collectBuy = await buyOrderLabels({
        supabase: clientA,
        orderId: collect.id as string,
      });
      if (!collectBuy.ok && /collect/i.test(collectBuy.reason)) {
        pass("collect order rejected", collectBuy.reason);
      } else fail("collect reject", JSON.stringify(collectBuy));

      const unpaid = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true, status: "AWAITING_PAYMENT" },
      );
      const unpaidBuy = await buyOrderLabels({
        supabase: clientA,
        orderId: unpaid.id as string,
      });
      if (!unpaidBuy.ok && /AWAITING_PAYMENT|status/i.test(unpaidBuy.reason)) {
        pass("unpaid order rejected", unpaidBuy.reason);
      } else fail("unpaid reject", JSON.stringify(unpaidBuy));

      const other = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        { packed: true },
      );
      const cross = await buyOrderLabels({
        supabase: clientA,
        orderId: other.id as string,
      });
      const otherShips = await readShipments(other.id as string);
      if (!cross.ok && otherShips.length === 0) {
        pass("another shop's order cannot be labelled", cross.reason);
      } else fail("RLS label", JSON.stringify({ cross, otherShips }));

      const manual = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: false },
      );
      const quoted = await quoteShippingRates(clientA, manual.id as string);
      const rate = quoted.rates[0];
      if (!rate) {
        fail("manual dispatch route path", "no rates");
      } else {
        const tx = await purchaseLabel(rate.objectId);
        const dispatched = await dispatchOrder(clientA, manual.id as string, {
          trackingNumber: tx.tracking_number?.trim() || "ZZMANUAL1",
          carrier: rate.carrier,
          labelUrl: tx.label_url,
          shippoShipmentId: quoted.shipmentId,
          shippoTransactionId: tx.object_id,
        });
        const manualOrder = await readOrder(manual.id as string);
        if (
          dispatched.action === "dispatched" &&
          manualOrder?.status === "DISPATCHED"
        ) {
          pass("existing manual dispatch still works on an unpacked order");
        } else {
          fail("manual dispatch", JSON.stringify({ dispatched, manualOrder }));
        }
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
    console.error("verify-buy-order-labels crashed:", err);
    exitCode = 1;
  } finally {
    for (const shop of shops) {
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
