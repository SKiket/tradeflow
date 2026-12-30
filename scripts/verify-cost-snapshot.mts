/**
 * Step 58c — cost snapshot on order lines.
 * Throwaway ZZ-TEST-SNAP-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 * DB cases skip until 20261230180000_order_item_cost_snapshot.sql is applied.
 *
 *   npx --yes tsx scripts/verify-cost-snapshot.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const MIGRATION = "supabase/migrations/20261230180000_order_item_cost_snapshot.sql";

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
process.env.TEMPLATES_ENABLED = "true";

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { lineProfit } = await import("../src/lib/profit/line-profit.ts");
const { placeStorefrontOrder, PlaceStorefrontOrderError } = await import(
  "../src/lib/orders/place-storefront-order.ts"
);
const { createDraftOrderFromParse } = await import(
  "../src/lib/orders/create-draft-order.ts"
);
const { cancelAwaitingPaymentOrder } = await import(
  "../src/lib/orders/confirm-draft-order.ts"
);
const { receiveStock } = await import("../src/lib/inventory/receive-stock.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
type OrderParseResult = import("../src/lib/ai/tasks/order-parse.ts").OrderParseResult;

const admin = createAdminClient();
const stripe = new Stripe(stripeKey);
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-SNAP-${tag}`;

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
    const detail = err instanceof Error ? err.message : JSON.stringify(err);
    console.error(`FAIL  ${name} — ${detail}`);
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

function sleep(ms: number) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

let phoneSeq = 0;
function fakePhone() {
  phoneSeq += 1;
  return `+44770092${String(phoneSeq).padStart(4, "0")}`;
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  whatsappPhone: string;
  client: SupabaseClient;
};

type Product = {
  productId: string;
  variantId: string;
  name: string;
  pricePence: number;
};

type ItemSnap = {
  product_variant_id: string;
  quantity: number;
  unit_price_pence: number;
  cost_pence_snapshot: number | null;
};

async function createShop(): Promise<Shop> {
  const slug = `zz-test-snap-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-snap-${tag}@example.com`;
  const password = `ZzSnap-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const whatsappPhone = fakePhone();
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: created.user.id,
      name: NAME,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: whatsappPhone,
      seller_whatsapp_phone_e164: fakePhone(),
      delivery_collect_enabled: true,
      delivery_standard_enabled: false,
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
    whatsappPhone,
    client,
  };
}

async function connectStripe(shop: Shop, accountId: { current: string | null }) {
  const account = await stripe.accounts.create({
    type: "custom",
    country: "GB",
    email: shop.email,
    business_type: "individual",
    capabilities: { transfers: { requested: true } },
    business_profile: {
      mcc: "5734",
      product_description: "Jelillow test seller",
      url: "https://jelillow.com",
    },
    individual: {
      first_name: "Test",
      last_name: "Seller",
      email: shop.email,
      phone: "+447700904001",
      dob: { day: 1, month: 1, year: 1990 },
      address: {
        line1: "10 Downing Street",
        city: "London",
        postal_code: "SW1A 2AA",
        country: "GB",
      },
    },
    external_account: {
      object: "bank_account",
      country: "GB",
      currency: "gbp",
      account_holder_name: "Test Seller",
      account_holder_type: "individual",
      routing_number: "108800",
      account_number: "00012345",
    },
    tos_acceptance: { date: Math.floor(Date.now() / 1000), ip: "127.0.0.1" },
  });
  accountId.current = account.id;
  let transfers = account.capabilities?.transfers;
  for (let i = 0; i < 40 && transfers !== "active"; i += 1) {
    await sleep(1500);
    transfers = (await stripe.accounts.retrieve(account.id)).capabilities?.transfers;
  }
  assert(transfers === "active", `connected account transfers ${transfers}`);
  const { error } = await admin
    .from("businesses")
    .update({
      stripe_connected_account_id: account.id,
      stripe_charges_enabled: true,
      stripe_transfers_capability_active: true,
    })
    .eq("id", shop.businessId);
  if (error) throw error;
}

async function deleteShop(shop: Shop, accountId: string | null) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  const { data: orders } = await admin
    .from("orders")
    .select("id, stripe_checkout_session_id")
    .eq("business_id", shop.businessId);
  for (const order of orders ?? []) {
    if (order.stripe_checkout_session_id) {
      await stripe.checkout.sessions.expire(order.stripe_checkout_session_id).catch(() => {});
    }
  }
  await admin.from("stock_receipts").delete().eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("order_shipments").delete().eq("business_id", shop.businessId);
    await admin.from("orders").delete().in("id", orderIds);
  }
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("pending_replays").delete().eq("business_id", shop.businessId);
  await admin.from("inventory_movements").delete().eq("business_id", shop.businessId);
  await admin.from("product_variants").delete().eq("business_id", shop.businessId);
  await admin.from("products").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
  if (accountId) {
    await stripe.accounts.del(accountId).catch((err) => {
      console.error(`cleanup account: ${(err as Error).message}`);
    });
  }
}

async function seedProduct(
  shop: Shop,
  stock: number,
  avg: number | null,
  pricePence = 1000,
): Promise<Product> {
  const name = `ZZ Snap ${randomUUID().slice(0, 6)}`;
  const { data: product, error } = await admin
    .from("products")
    .insert({
      business_id: shop.businessId,
      name,
      price_pence: pricePence,
      active: true,
    })
    .select("id")
    .single();
  if (error) throw error;
  const row: Record<string, unknown> = {
    business_id: shop.businessId,
    product_id: product.id,
    label: "Default",
    stock_quantity: stock,
    reserved_quantity: 0,
    track_inventory: true,
  };
  if (avg !== null) row.avg_cost_pence = avg;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert(row)
    .select("id")
    .single();
  if (vErr) throw vErr;
  return {
    productId: product.id as string,
    variantId: variant.id as string,
    name,
    pricePence,
  };
}

async function variantAvg(id: string) {
  const { data, error } = await admin
    .from("product_variants")
    .select("avg_cost_pence, stock_quantity")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data as { avg_cost_pence: number | null; stock_quantity: number };
}

async function itemsFor(orderId: string): Promise<ItemSnap[]> {
  const { data, error } = await admin
    .from("order_items")
    .select("product_variant_id, quantity, unit_price_pence, cost_pence_snapshot")
    .eq("order_id", orderId);
  if (error) throw error;
  return (data ?? []) as ItemSnap[];
}

function parseFor(products: Array<{ product: Product; quantity: number }>): OrderParseResult {
  return {
    intent: "order",
    confidence: 1,
    language: "en",
    needs_clarification: false,
    clarification_message: null,
    items: products.map(({ product, quantity }) => ({
      product_query: product.name,
      variant_query: "Default",
      quantity,
      matched_product_id: product.productId,
      matched_variant_id: product.variantId,
      match_confidence: 1,
    })),
  };
}

async function seedBuyer(shop: Shop) {
  const phone = fakePhone();
  const { data: customer, error } = await admin
    .from("customers")
    .insert({
      business_id: shop.businessId,
      phone_e164: phone,
      name: `${NAME} buyer`,
      preferred_language: "en",
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return {
    customerId: customer.id as string,
    phone: customer.phone_e164 as string,
    threadId: randomUUID(),
  };
}

async function placeDraft(
  shop: Shop,
  products: Array<{ product: Product; quantity: number }>,
) {
  const buyer = await seedBuyer(shop);
  const outcome = await createDraftOrderFromParse({
    businessId: shop.businessId,
    customerId: buyer.customerId,
    customerPhoneE164: buyer.phone,
    threadId: buyer.threadId,
    parseResult: parseFor(products),
    supabase: admin,
    skipReplayEnqueue: true,
  });
  assert(
    outcome.action === "draft_created" || outcome.action === "draft_updated",
    `draft action ${outcome.action}`,
  );
  return outcome as Extract<typeof outcome, { orderId: string }>;
}

async function placeStorefront(
  shop: Shop,
  items: Array<{ variantId: string; quantity: number }>,
) {
  const phone = fakePhone();
  try {
    return await placeStorefrontOrder({
      businessId: shop.businessId,
      items,
      customerName: `${NAME} buyer`,
      customerPhone: phone,
      supabase: admin,
    });
  } catch (err) {
    if (err instanceof PlaceStorefrontOrderError) {
      throw new Error(`${err.code}: ${err.message}`);
    }
    throw err;
  }
}

const HELPER_CASES = [
  "line profit with quantity 1",
  "line profit with quantity greater than 1",
  "null snapshot keeps cost and profit null, not zero",
];

const DB_CASES = [
  "storefront order for a costed variant stores the snapshot",
  "WhatsApp draft for a costed variant stores the snapshot",
  "uncosted variant stores NULL",
  "receive_stock changes the average and the existing line keeps its old snapshot",
  "a sale and a cancellation leave avg_cost_pence unchanged",
  "mixed basket stores one value and one NULL",
];

async function columnReady() {
  const { error } = await admin.from("order_items").select("cost_pence_snapshot").limit(1);
  return !error;
}

async function main() {
  let shop: Shop | null = null;
  const accountId = { current: null as string | null };

  await check(HELPER_CASES[0], () => {
    const got = lineProfit(1, 1000, 250);
    assert(got.revenuePence === 1000, JSON.stringify(got));
    assert(got.costPence === 250, JSON.stringify(got));
    assert(got.profitPence === 750, JSON.stringify(got));
  });

  await check(HELPER_CASES[1], () => {
    const got = lineProfit(3, 1000, 250);
    assert(got.revenuePence === 3000, JSON.stringify(got));
    assert(got.costPence === 750, JSON.stringify(got));
    assert(got.profitPence === 2250, JSON.stringify(got));
  });

  await check(HELPER_CASES[2], () => {
    const got = lineProfit(2, 800, null);
    assert(got.revenuePence === 1600, JSON.stringify(got));
    assert(got.costPence === null, `cost ${got.costPence}`);
    assert(got.profitPence === null, `profit ${got.profitPence}`);
    assert(got.costPence !== 0 && got.profitPence !== 0, "null treated as zero");
  });

  const ready = await columnReady();
  if (!ready) {
    for (const name of DB_CASES) skip(name, `apply ${MIGRATION} first`);
  } else {
    try {
      shop = await createShop();
      await connectStripe(shop, accountId);

      const costed = await seedProduct(shop, 20, 180, 1200);
      const uncosted = await seedProduct(shop, 20, null, 900);
      const mixedCosted = await seedProduct(shop, 20, 220, 1500);
      const mixedUncosted = await seedProduct(shop, 20, null, 700);

      await check(DB_CASES[0], async () => {
        const placed = await placeStorefront(shop!, [{ variantId: costed.variantId, quantity: 2 }]);
        const rows = await itemsFor(placed.orderId);
        assert(rows.length === 1, `items ${rows.length}`);
        assert(rows[0].cost_pence_snapshot === 180, `snapshot ${rows[0].cost_pence_snapshot}`);
        assert(rows[0].quantity === 2, `qty ${rows[0].quantity}`);
      });

      await check(DB_CASES[1], async () => {
        const placed = await placeDraft(shop!, [{ product: costed, quantity: 1 }]);
        const rows = await itemsFor(placed.orderId);
        assert(rows.length === 1, `items ${rows.length}`);
        assert(rows[0].cost_pence_snapshot === 180, `snapshot ${rows[0].cost_pence_snapshot}`);
      });

      await check(DB_CASES[2], async () => {
        const store = await placeStorefront(shop!, [
          { variantId: uncosted.variantId, quantity: 1 },
        ]);
        const storeRows = await itemsFor(store.orderId);
        assert(storeRows[0]?.cost_pence_snapshot === null, `store ${storeRows[0]?.cost_pence_snapshot}`);

        const draft = await placeDraft(shop!, [{ product: uncosted, quantity: 1 }]);
        const draftRows = await itemsFor(draft.orderId);
        assert(draftRows[0]?.cost_pence_snapshot === null, `draft ${draftRows[0]?.cost_pence_snapshot}`);
      });

      await check(DB_CASES[3], async () => {
        const placed = await placeStorefront(shop!, [
          { variantId: costed.variantId, quantity: 1 },
        ]);
        const before = await itemsFor(placed.orderId);
        assert(before[0]?.cost_pence_snapshot === 180, `before ${before[0]?.cost_pence_snapshot}`);
        const received = await receiveStock(shop!.client, {
          variantId: costed.variantId,
          quantity: 4,
          unitCostPence: 400,
        });
        assert(received.avgCostPence !== 180, `avg still ${received.avgCostPence}`);
        const after = await itemsFor(placed.orderId);
        assert(after[0]?.cost_pence_snapshot === 180, `after ${after[0]?.cost_pence_snapshot}`);
        const state = await variantAvg(costed.variantId);
        assert(state.avg_cost_pence === received.avgCostPence, "variant avg mismatch");
      });

      await check(DB_CASES[4], async () => {
        const saleVariant = await seedProduct(shop!, 10, 310, 1100);
        const cancelVariant = await seedProduct(shop!, 10, 340, 1100);

        const sold = await placeStorefront(shop!, [
          { variantId: saleVariant.variantId, quantity: 2 },
        ]);
        const { error: fErr } = await admin.rpc("fulfil_paid_order", {
          p_order_id: sold.orderId,
        });
        if (fErr) throw fErr;
        const afterSale = await variantAvg(saleVariant.variantId);
        assert(afterSale.avg_cost_pence === 310, `sale avg ${afterSale.avg_cost_pence}`);
        assert(afterSale.stock_quantity === 8, `sale stock ${afterSale.stock_quantity}`);

        const pending = await placeStorefront(shop!, [
          { variantId: cancelVariant.variantId, quantity: 1 },
        ]);
        const cancelled = await cancelAwaitingPaymentOrder({
          supabase: admin,
          businessId: shop!.businessId,
          orderId: pending.orderId,
          notifyBuyer: false,
        });
        assert(cancelled.action === "cancelled", `cancel ${cancelled.action}`);
        const afterCancel = await variantAvg(cancelVariant.variantId);
        assert(afterCancel.avg_cost_pence === 340, `cancel avg ${afterCancel.avg_cost_pence}`);
      });

      await check(DB_CASES[5], async () => {
        const store = await placeStorefront(shop!, [
          { variantId: mixedCosted.variantId, quantity: 1 },
          { variantId: mixedUncosted.variantId, quantity: 1 },
        ]);
        const storeRows = await itemsFor(store.orderId);
        assert(storeRows.length === 2, `store items ${storeRows.length}`);
        const costedRow = storeRows.find((r) => r.product_variant_id === mixedCosted.variantId);
        const uncostedRow = storeRows.find(
          (r) => r.product_variant_id === mixedUncosted.variantId,
        );
        assert(costedRow?.cost_pence_snapshot === 220, `mixed store costed ${costedRow?.cost_pence_snapshot}`);
        assert(
          uncostedRow?.cost_pence_snapshot === null,
          `mixed store uncosted ${uncostedRow?.cost_pence_snapshot}`,
        );

        const draft = await placeDraft(shop!, [
          { product: mixedCosted, quantity: 1 },
          { product: mixedUncosted, quantity: 1 },
        ]);
        const draftRows = await itemsFor(draft.orderId);
        assert(draftRows.length === 2, `draft items ${draftRows.length}`);
        const draftCosted = draftRows.find((r) => r.product_variant_id === mixedCosted.variantId);
        const draftUncosted = draftRows.find(
          (r) => r.product_variant_id === mixedUncosted.variantId,
        );
        assert(draftCosted?.cost_pence_snapshot === 220, `mixed draft costed ${draftCosted?.cost_pence_snapshot}`);
        assert(
          draftUncosted?.cost_pence_snapshot === null,
          `mixed draft uncosted ${draftUncosted?.cost_pence_snapshot}`,
        );
      });
    } catch (err) {
      results.push(false);
      console.error(
        `FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`,
      );
    }
  }

  try {
    if (shop) await deleteShop(shop, accountId.current);
  } catch (err) {
    results.push(false);
    console.error(
      `FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`,
    );
  }
  const { data: leftover } = await admin
    .from("businesses")
    .select("slug")
    .like("slug", `zz-test-snap-${tag}%`);
  if (leftover?.length) {
    results.push(false);
    console.error("FAIL  cleanup leftover shop");
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
