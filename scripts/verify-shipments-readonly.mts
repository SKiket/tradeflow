/**
 * Step 35a — sellers can only READ their order_shipments rows.
 * Throwaway ZZ-TEST-SHIPRO-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Shippo TEST key only.
 * Engine checks always. DB grant checks run after
 * 20261220300000_order_shipments_readonly.sql is applied.
 * Grants (authenticated SELECT only, anon none) verified directly in the SQL editor on 2026-12-21.
 *
 *   npx --yes tsx scripts/verify-shipments-readonly.mts
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { buyOrderLabels } from "../src/lib/orders/buy-order-labels.ts";
import { purchaseLabel } from "../src/lib/shippo/client.ts";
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
const shippoKey = process.env.SHIPPO_API_KEY?.trim() ?? "";
if (!shippoKey.startsWith("shippo_test_")) {
  console.error("Abort: SHIPPO_API_KEY must be a Shippo TEST key");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-SHIPRO-${tag}`;
const started = Date.now();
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

type HeartbeatRow = Record<string, unknown>;

async function snapshotHeartbeats(): Promise<HeartbeatRow[]> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .order("job_name");
  if (error) throw error;
  return (data ?? []) as HeartbeatRow[];
}

async function restoreHeartbeats(rows: HeartbeatRow[]) {
  const { data: current, error: readError } = await admin
    .from("cron_heartbeats")
    .select("job_name");
  if (readError) throw readError;
  const keep = new Set(rows.map((row) => String(row.job_name)));
  for (const row of current ?? []) {
    const job = String(row.job_name);
    if (!keep.has(job)) {
      await admin.from("cron_heartbeats").delete().eq("job_name", job);
    }
  }
  for (const row of rows) {
    const { error } = await admin.from("cron_heartbeats").upsert(row, {
      onConflict: "job_name",
    });
    if (error) throw error;
  }
}

function heartbeatsMatch(before: HeartbeatRow[], after: HeartbeatRow[]): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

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

function walkTs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walkTs(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

function sessionShipmentWrites(): string[] {
  const hits: string[] = [];
  for (const file of walkTs(resolve(root, "src"))) {
    const text = readFileSync(file, "utf8");
    const re =
      /([A-Za-z_][\w]*)\s*\n?\s*\.from\(["']order_shipments["']\)\s*\n?\s*\.(insert|update|delete|upsert)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      const client = match[1]!;
      if (client !== "admin" && client !== "writer") {
        hits.push(`${file.replace(root + "\\", "").replace(root + "/", "")}: ${client}.${match[2]}`);
      }
    }
  }
  return hits;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-shipro-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-shipro-${tag}-${suffix}@example.com`;
  const password = `ZzShipRo-${tag}!aA1`;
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
      seller_whatsapp_phone_e164: fakePhone(),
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
    email,
    password,
    businessId: business.id as string,
  };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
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
      name: `ZZ-TEST-SHIPRO ${tag}`,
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
      name: `ZZ ShipRo Tea ${tag}`,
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
  return { variantId: variant.id as string };
}

async function createOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  parcels: Array<{ size: string; weightGrams: number; units: number }>,
) {
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-SR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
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
      thread_id: randomUUID(),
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

async function readShipments(orderId: string) {
  const { data, error } = await admin
    .from("order_shipments")
    .select("id, parcel_index, tracking_number, business_id")
    .eq("order_id", orderId)
    .order("parcel_index", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

function shipmentDraft(params: {
  orderId: string;
  businessId: string;
  parcelIndex: number;
}) {
  return {
    order_id: params.orderId,
    business_id: params.businessId,
    parcel_index: params.parcelIndex,
    size_class: "small",
    weight_grams: 500,
    carrier: "Evri",
    service: "Standard",
    label_cost_pence: 285,
    tracking_number: `ZZ${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`,
  };
}

async function main() {
  let exitCode = 0;
  const shops: Shop[] = [];
  const heartbeatsBefore = await snapshotHeartbeats();

  try {
    const writes = sessionShipmentWrites();
    check(
      "no remaining session-client write to order_shipments in src/",
      writes.length === 0,
      writes.join("; ") || "none",
    );

    const shopA = await createShop("a");
    const shopB = await createShop("b");
    shops.push(shopA, shopB);
    const clientA = await signIn(shopA);
    const clientB = await signIn(shopB);
    const customerA = await createCustomer(shopA.businessId);
    const customerB = await createCustomer(shopB.businessId);
    const catalogA = await createCatalog(shopA.businessId);
    const catalogB = await createCatalog(shopB.businessId);

    const two = await createOrder(shopA.businessId, customerA, catalogA.variantId, [
      { size: "small", weightGrams: 400, units: 1 },
      { size: "small", weightGrams: 420, units: 1 },
    ]);
    const twoBuy = await buyOrderLabels({
      supabase: clientA,
      orderId: two.id as string,
    });
    const twoShips = await readShipments(two.id as string);
    check(
      "seller-session buyOrderLabels buys one label per packed parcel",
      twoBuy.ok === true &&
        twoShips.length === 2 &&
        twoShips[0]?.parcel_index === 0 &&
        twoShips[1]?.parcel_index === 1,
      JSON.stringify({ twoBuy, twoShips }),
    );

    const again = await buyOrderLabels({
      supabase: clientA,
      orderId: two.id as string,
    });
    const twoAgain = await readShipments(two.id as string);
    check(
      "second seller-session buy is idempotent",
      again.ok === true && twoAgain.length === 2,
      JSON.stringify({ again, count: twoAgain.length }),
    );

    const partial = await createOrder(
      shopA.businessId,
      customerA,
      catalogA.variantId,
      [
        { size: "small", weightGrams: 400, units: 1 },
        { size: "small", weightGrams: 420, units: 1 },
      ],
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
    const failShips = await readShipments(partial.id as string);
    const { data: partialOrder } = await admin
      .from("orders")
      .select("status")
      .eq("id", partial.id)
      .maybeSingle();
    check(
      "partial failure keeps bought labels",
      firstTry.ok === false &&
        firstTry.bought === 1 &&
        failShips.length === 1 &&
        failShips[0]?.parcel_index === 0 &&
        partialOrder?.status === "PAID",
      JSON.stringify({ firstTry, failShips, status: partialOrder?.status }),
    );

    const locked = await createOrder(
      shopA.businessId,
      customerA,
      catalogA.variantId,
      [{ size: "small", weightGrams: 500, units: 1 }],
    );
    await admin
      .from("orders")
      .update({ labels_claimed_at: new Date().toISOString() })
      .eq("id", locked.id);
    const lockedBuy = await buyOrderLabels({
      supabase: clientA,
      orderId: locked.id as string,
    });
    const lockedShips = await readShipments(locked.id as string);
    check(
      "purchase lock respected with seller-session client",
      lockedBuy.ok === false &&
        lockedBuy.reason === "already_in_progress" &&
        lockedShips.length === 0,
      JSON.stringify({ lockedBuy, lockedShips }),
    );

    const other = await createOrder(
      shopB.businessId,
      customerB,
      catalogB.variantId,
      [{ size: "small", weightGrams: 500, units: 1 }],
    );
    const otherBuy = await buyOrderLabels({
      supabase: clientB,
      orderId: other.id as string,
    });
    const otherShips = await readShipments(other.id as string);
    if (!otherBuy.ok || otherShips.length !== 1) {
      throw new Error(`shop B buy failed: ${JSON.stringify(otherBuy)}`);
    }

    const ownShip = twoShips[0]!;
    const insertOwn = await clientA.from("order_shipments").insert(
      shipmentDraft({
        orderId: two.id as string,
        businessId: shopA.businessId,
        parcelIndex: 8,
      }),
    );
    if (!insertOwn.error) {
      await admin
        .from("order_shipments")
        .delete()
        .eq("order_id", two.id)
        .eq("parcel_index", 8);
    }
    check(
      "seller INSERT of own shipment row is rejected",
      Boolean(insertOwn.error),
      insertOwn.error?.message ?? "insert succeeded",
    );

    const beforeTrack = String(ownShip.tracking_number);
    const updateOwn = await clientA
      .from("order_shipments")
      .update({ tracking_number: "FORGEDTRACK" })
      .eq("id", ownShip.id)
      .select("id");
    const afterUpdate = await readShipments(two.id as string);
    check(
      "seller UPDATE of own shipment row is rejected",
      (Boolean(updateOwn.error) || (updateOwn.data ?? []).length === 0) &&
        afterUpdate[0]?.tracking_number === beforeTrack,
      JSON.stringify({
        error: updateOwn.error?.message ?? null,
        updated: updateOwn.data,
        tracking: afterUpdate[0]?.tracking_number,
      }),
    );

    const deleteOwn = await clientA
      .from("order_shipments")
      .delete()
      .eq("id", ownShip.id)
      .select("id");
    const afterDelete = await readShipments(two.id as string);
    check(
      "seller DELETE of own shipment row is rejected",
      (Boolean(deleteOwn.error) || (deleteOwn.data ?? []).length === 0) &&
        afterDelete.length === 2,
      JSON.stringify({
        error: deleteOwn.error?.message ?? null,
        deleted: deleteOwn.data,
        remaining: afterDelete.length,
      }),
    );

    const selectOwn = await clientA
      .from("order_shipments")
      .select("id, order_id")
      .eq("order_id", two.id);
    check(
      "seller SELECT of own shipment rows works",
      !selectOwn.error && (selectOwn.data ?? []).length === 2,
      JSON.stringify({
        error: selectOwn.error?.message ?? null,
        count: (selectOwn.data ?? []).length,
      }),
    );

    const selectOther = await clientA
      .from("order_shipments")
      .select("id")
      .eq("order_id", other.id);
    check(
      "seller SELECT of another shop's shipment rows returns nothing",
      !selectOther.error && (selectOther.data ?? []).length === 0,
      JSON.stringify({
        error: selectOther.error?.message ?? null,
        count: (selectOther.data ?? []).length,
      }),
    );

    const serviceDraft = shipmentDraft({
      orderId: two.id as string,
      businessId: shopA.businessId,
      parcelIndex: 7,
    });
    const serviceInsert = await admin
      .from("order_shipments")
      .insert(serviceDraft)
      .select("id")
      .maybeSingle();
    const serviceUpdate = serviceInsert.data?.id
      ? await admin
          .from("order_shipments")
          .update({ tracking_status: "TRANSIT" })
          .eq("id", serviceInsert.data.id)
          .select("id, tracking_status")
          .maybeSingle()
      : { data: null, error: serviceInsert.error };
    const serviceDelete = serviceInsert.data?.id
      ? await admin
          .from("order_shipments")
          .delete()
          .eq("id", serviceInsert.data.id)
      : { error: serviceInsert.error };
    check(
      "service role still writes order_shipments",
      !serviceInsert.error &&
        Boolean(serviceInsert.data?.id) &&
        !serviceUpdate.error &&
        serviceUpdate.data?.tracking_status === "TRANSIT" &&
        !serviceDelete.error,
      JSON.stringify({
        insert: serviceInsert.error?.message ?? serviceInsert.data,
        update: serviceUpdate.error?.message ?? serviceUpdate.data,
        delete: serviceDelete.error?.message ?? "ok",
      }),
    );
  } catch (err) {
    console.error("verify-shipments-readonly crashed:", err);
    exitCode = 1;
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
    await restoreHeartbeats(heartbeatsBefore).catch((e) =>
      console.error(
        "heartbeat restore failed",
        e instanceof Error ? e.message : e,
      ),
    );
  }

  const heartbeatsAfter = await snapshotHeartbeats().catch(() => null);
  check(
    "cron_heartbeats rows left unchanged",
    Boolean(heartbeatsAfter) &&
      heartbeatsMatch(heartbeatsBefore, heartbeatsAfter ?? []),
    heartbeatsAfter
      ? heartbeatsMatch(heartbeatsBefore, heartbeatsAfter)
        ? "matched"
        : "changed"
      : "could not re-read heartbeats",
  );

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed, ${skipped.length} skipped (${results.length} total)`,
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
