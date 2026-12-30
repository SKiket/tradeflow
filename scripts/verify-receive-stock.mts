/**
 * Step 58a — receive stock with unit cost and running average cost.
 * Throwaway ZZ-TEST-RECV-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 * DB cases skip until 20261230170000_receive_stock.sql is applied.
 *
 *   npx --yes tsx scripts/verify-receive-stock.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const MIGRATION = "supabase/migrations/20261230170000_receive_stock.sql";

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
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { nextAverageCostPence } = await import("../src/lib/inventory/average-cost.ts");
const { receiveStock, setOpeningCost, ReceiveStockError } = await import(
  "../src/lib/inventory/receive-stock.ts"
);
const { inventoryCopy } = await import("../src/lib/inventory/movements-copy.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-RECV-${tag}`;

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
    const detail =
      err instanceof Error ? err.message : JSON.stringify(err);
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

const src = (path: string) => readFileSync(resolve(root, path), "utf8");

let phoneSeq = 0;
function fakePhone() {
  phoneSeq += 1;
  return `+44770091${String(phoneSeq).padStart(4, "0")}`;
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  client: SupabaseClient;
};

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-recv-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG) throw new Error("refusing pilot");
  const email = `zz-recv-${tag}-${suffix}@example.com`;
  const password = `ZzRecv-${tag}!aA1`;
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
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fakePhone(),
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
    client,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  await admin.from("stock_receipts").delete().eq("business_id", shop.businessId);
  const { data: orders } = await admin.from("orders").select("id").eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  await admin.from("inventory_movements").delete().eq("business_id", shop.businessId);
  await admin.from("product_variants").delete().eq("business_id", shop.businessId);
  await admin.from("products").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function seedVariant(
  shop: Shop,
  stock: number,
  avg: number | null = null,
) {
  const { data: product, error } = await admin
    .from("products")
    .insert({
      business_id: shop.businessId,
      name: `ZZ Recv ${randomUUID().slice(0, 6)}`,
      price_pence: 1000,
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
    .select("id, stock_quantity, avg_cost_pence, track_inventory")
    .single();
  if (vErr) throw vErr;
  return variant as {
    id: string;
    stock_quantity: number;
    avg_cost_pence: number | null;
    track_inventory: boolean;
  };
}

async function variantState(id: string) {
  const { data, error } = await admin
    .from("product_variants")
    .select("stock_quantity, avg_cost_pence, track_inventory")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data as {
    stock_quantity: number;
    avg_cost_pence: number | null;
    track_inventory: boolean;
  };
}

async function expectCode(fn: () => Promise<unknown>, code: string) {
  try {
    await fn();
  } catch (err) {
    assert(err instanceof ReceiveStockError, `not typed: ${String(err)}`);
    assert(err.code === code, `code ${err.code} want ${code}: ${err.message}`);
    return;
  }
  throw new Error(`expected ${code}`);
}

const DB_CASES = [
  "first receipt with no prior cost sets avg to the unit cost",
  "second receipt gives the weighted average, including rounding",
  "receipt on zero or negative stock resets avg to the new cost",
  "stock, purchase movement and receipt row stay consistent",
  "another shop cannot receive into this variant",
  "invalid quantity or cost is rejected",
  "set_opening_cost works once then refuses",
  "a sale does not change avg_cost_pence",
  "helper and SQL agree on random cases",
];

async function main() {
  const shops: Shop[] = [];
  try {
    await check("migration is additive and names the new objects", () => {
      const sql = src(MIGRATION);
      assert(/ADD COLUMN IF NOT EXISTS avg_cost_pence integer NULL/.test(sql), "column");
      assert(/CHECK \(avg_cost_pence IS NULL OR avg_cost_pence >= 0\)/.test(sql), "avg check");
      assert(/CREATE TABLE IF NOT EXISTS public\.stock_receipts/.test(sql), "table");
      assert(/stock_receipts_variant_created_idx/.test(sql), "index");
      assert(/ENABLE ROW LEVEL SECURITY/.test(sql), "rls");
      assert(/'purchase'/.test(sql), "purchase reason");
      assert(/CREATE OR REPLACE FUNCTION public\.receive_stock/.test(sql), "receive");
      assert(/CREATE OR REPLACE FUNCTION public\.set_opening_cost/.test(sql), "opening");
      assert(/SET search_path = ''/.test(sql), "search_path");
      assert(/auth\.uid\(\)/.test(sql), "ownership");
      assert(!/track_inventory\s*=/.test(sql), "must not flip track_inventory");
      assert(!/\b(DROP TABLE|TRUNCATE)\b/i.test(sql), "not additive");
    });

    await check("helper matches the agreed average formula", () => {
      assert(nextAverageCostPence(0, null, 4, 250) === 250, "first cost");
      assert(nextAverageCostPence(10, 100, 10, 200) === 150, "equal weights");
      assert(nextAverageCostPence(1, 100, 2, 101) === 101, "rounding");
      assert(nextAverageCostPence(0, 400, 3, 150) === 150, "zero stock");
      assert(nextAverageCostPence(-2, 400, 3, 150) === 150, "negative stock");
      assert(nextAverageCostPence(5, null, 2, 80) === 80, "null avg");
    });

    await check("purchase wording is on the movement type", () => {
      assert(inventoryCopy("en").reasons.purchase(null) === "You received stock", "en");
      assert(inventoryCopy("fr").reasons.purchase(null) === "Vous avez reçu du stock", "fr");
      assert(/\| "purchase"/.test(src("src/lib/inventory/movements.ts")), "type");
    });

    await check("sales, cancellations and returns do not write avg_cost_pence", () => {
      for (const file of [
        "src/lib/orders/fulfil-order.ts",
        "src/lib/orders/cancel-late-order.ts",
        "src/lib/orders/request-return.ts",
        "supabase/migrations/20261117180000_inventory_movements.sql",
        "supabase/migrations/20261117230000_mark_order_returned.sql",
      ]) {
        assert(!/avg_cost_pence/.test(src(file)), file);
      }
    });

    const probe = await admin.from("product_variants").select("avg_cost_pence").limit(1);
    const ready = !probe.error;
    if (probe.error && !/avg_cost_pence|schema cache|does not exist/i.test(probe.error.message)) {
      throw probe.error;
    }
    if (!ready) {
      for (const name of DB_CASES) skip(name, "receive_stock migration not applied");
      return;
    }

    const a = await createShop("a");
    shops.push(a);
    const b = await createShop("b");
    shops.push(b);

    await check(DB_CASES[0], async () => {
      const v = await seedVariant(a, 0, null);
      const out = await receiveStock(a.client, {
        variantId: v.id,
        quantity: 4,
        unitCostPence: 250,
        supplier: "Tea Co",
        reference: "INV-1",
      });
      assert(out.avgCostPence === 250 && out.stockAfter === 4, JSON.stringify(out));
      const state = await variantState(v.id);
      assert(state.avg_cost_pence === 250 && state.stock_quantity === 4, JSON.stringify(state));
      assert(state.track_inventory === true, "track flag changed");
    });

    await check(DB_CASES[1], async () => {
      const v = await seedVariant(a, 10, 100);
      const first = await receiveStock(a.client, {
        variantId: v.id,
        quantity: 10,
        unitCostPence: 200,
      });
      assert(first.avgCostPence === 150, `avg ${first.avgCostPence}`);
      const round = await seedVariant(a, 1, 100);
      const second = await receiveStock(a.client, {
        variantId: round.id,
        quantity: 2,
        unitCostPence: 101,
      });
      assert(second.avgCostPence === nextAverageCostPence(1, 100, 2, 101), `round ${second.avgCostPence}`);
    });

    await check(DB_CASES[2], async () => {
      const zero = await seedVariant(a, 0, 400);
      const z = await receiveStock(a.client, {
        variantId: zero.id,
        quantity: 3,
        unitCostPence: 150,
      });
      assert(z.avgCostPence === 150 && z.stockAfter === 3, JSON.stringify(z));
      const neg = await seedVariant(a, 5, 400);
      const { error } = await admin
        .from("product_variants")
        .update({ stock_quantity: -2 })
        .eq("id", neg.id);
      if (error) throw error;
      const n = await receiveStock(a.client, {
        variantId: neg.id,
        quantity: 3,
        unitCostPence: 90,
      });
      assert(n.avgCostPence === 90 && n.stockAfter === 1, JSON.stringify(n));
    });

    await check(DB_CASES[3], async () => {
      const v = await seedVariant(a, 2, 100);
      const out = await receiveStock(a.client, {
        variantId: v.id,
        quantity: 5,
        unitCostPence: 180,
        supplier: "Leaf",
        reference: "PO-9",
      });
      const state = await variantState(v.id);
      assert(state.stock_quantity === out.stockAfter && state.avg_cost_pence === out.avgCostPence, "variant");
      const { data: move, error: mErr } = await admin
        .from("inventory_movements")
        .select("change, stock_after, reason")
        .eq("variant_id", v.id)
        .eq("reason", "purchase")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (mErr) throw mErr;
      assert(move?.change === 5 && move.stock_after === 7 && move.reason === "purchase", JSON.stringify(move));
      const { data: receipt, error: rErr } = await admin
        .from("stock_receipts")
        .select("quantity, unit_cost_pence, supplier, reference, business_id")
        .eq("variant_id", v.id)
        .maybeSingle();
      if (rErr) throw rErr;
      assert(
        receipt?.quantity === 5 &&
          receipt.unit_cost_pence === 180 &&
          receipt.supplier === "Leaf" &&
          receipt.reference === "PO-9" &&
          receipt.business_id === a.businessId,
        JSON.stringify(receipt),
      );
    });

    await check(DB_CASES[4], async () => {
      const v = await seedVariant(a, 3, 100);
      await expectCode(
        () => receiveStock(b.client, { variantId: v.id, quantity: 1, unitCostPence: 50 }),
        "not_allowed",
      );
      const state = await variantState(v.id);
      assert(state.stock_quantity === 3 && state.avg_cost_pence === 100, "changed");
    });

    await check(DB_CASES[5], async () => {
      const v = await seedVariant(a, 3, 100);
      await expectCode(
        () => receiveStock(a.client, { variantId: v.id, quantity: 0, unitCostPence: 50 }),
        "invalid_input",
      );
      await expectCode(
        () => receiveStock(a.client, { variantId: v.id, quantity: 1, unitCostPence: -1 }),
        "invalid_input",
      );
      await expectCode(
        () => receiveStock(a.client, { variantId: v.id, quantity: 100001, unitCostPence: 50 }),
        "invalid_input",
      );
      const state = await variantState(v.id);
      assert(state.stock_quantity === 3 && state.avg_cost_pence === 100, "changed");
    });

    await check(DB_CASES[6], async () => {
      const v = await seedVariant(a, 8, null);
      await setOpeningCost(a.client, v.id, 175);
      const once = await variantState(v.id);
      assert(once.avg_cost_pence === 175 && once.stock_quantity === 8, JSON.stringify(once));
      await expectCode(() => setOpeningCost(a.client, v.id, 200), "invalid_input");
      const again = await variantState(v.id);
      assert(again.avg_cost_pence === 175, "opening cost changed");
    });

    await check(DB_CASES[7], async () => {
      const v = await seedVariant(a, 6, 220);
      const { data: customer, error: cErr } = await admin
        .from("customers")
        .insert({
          business_id: a.businessId,
          phone_e164: fakePhone(),
          name: `${NAME} buyer`,
        })
        .select("id")
        .single();
      if (cErr) throw cErr;
      const { data: order, error: oErr } = await admin
        .from("orders")
        .insert({
          business_id: a.businessId,
          customer_id: customer.id,
          order_ref: `TF-RV${randomUUID().slice(0, 6).toUpperCase()}`,
          status: "AWAITING_PAYMENT",
          total_pence: 1000,
          channel: "whatsapp",
        })
        .select("id")
        .single();
      if (oErr) throw oErr;
      const { error: iErr } = await admin.from("order_items").insert({
        order_id: order.id,
        business_id: a.businessId,
        product_variant_id: v.id,
        quantity: 2,
        unit_price_pence: 1000,
      });
      if (iErr) throw iErr;
      const { error: fErr } = await admin.rpc("fulfil_paid_order", { p_order_id: order.id });
      if (fErr) throw fErr;
      const state = await variantState(v.id);
      assert(state.stock_quantity === 4, `stock ${state.stock_quantity}`);
      assert(state.avg_cost_pence === 220, `avg ${state.avg_cost_pence}`);
    });

    await check(DB_CASES[8], async () => {
      for (let i = 0; i < 6; i += 1) {
        const oldQty = (i % 3) - 1 + i;
        const oldAvg = i === 0 ? null : 50 + i * 17;
        const qty = 1 + (i % 5);
        const cost = 30 + i * 23;
        const startQty = oldQty <= 0 ? oldQty : oldQty;
        const v = await seedVariant(a, Math.max(startQty, 0), oldAvg);
        if (startQty < 0) {
          const { error } = await admin
            .from("product_variants")
            .update({ stock_quantity: startQty })
            .eq("id", v.id);
          if (error) throw error;
        } else if (startQty !== Math.max(startQty, 0)) {
          /* already set */
        }
        if (oldQty > 0 && oldQty !== v.stock_quantity) {
          const { error } = await admin
            .from("product_variants")
            .update({ stock_quantity: oldQty })
            .eq("id", v.id);
          if (error) throw error;
        }
        const before = await variantState(v.id);
        const expected = nextAverageCostPence(
          before.stock_quantity,
          before.avg_cost_pence,
          qty,
          cost,
        );
        const out = await receiveStock(a.client, {
          variantId: v.id,
          quantity: qty,
          unitCostPence: cost,
        });
        assert(out.avgCostPence === expected, `case ${i}: sql ${out.avgCostPence} helper ${expected}`);
      }
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    for (const shop of shops) {
      try {
        await deleteShop(shop);
      } catch (err) {
        results.push(false);
        console.error(`FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
      }
    }
    const { data: leftover } = await admin.from("businesses").select("slug").like("slug", `zz-test-recv-${tag}%`);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  cleanup leftover shop");
    }
    const passed = results.filter(Boolean).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
    process.exit(failed ? 1 : 0);
  }
}

void main();
