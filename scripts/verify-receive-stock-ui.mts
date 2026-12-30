/**
 * Step 58b — receive-stock UI helpers: pounds to pence and preview.
 * Throwaway ZZ-TEST-RECVUI-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 *
 *   npx --yes tsx scripts/verify-receive-stock-ui.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;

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

const { poundsInputToPence, parseReceiveQuantity, receivePreview } = await import(
  "../src/lib/inventory/cost-input.ts"
);
const { nextAverageCostPence } = await import("../src/lib/inventory/average-cost.ts");
const { receiveStock } = await import("../src/lib/inventory/receive-stock.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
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
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

let userId = "";
let businessId = "";
const email = `zz-recvui-${tag}@example.com`;
const password = `ZzRecvUi-${tag}!aA1`;
const slug = `zz-test-recvui-${tag}`.slice(0, 48);

async function cleanup() {
  if (businessId) {
    await admin.from("stock_receipts").delete().eq("business_id", businessId);
    await admin.from("inventory_movements").delete().eq("business_id", businessId);
    await admin.from("product_variants").delete().eq("business_id", businessId);
    await admin.from("products").delete().eq("business_id", businessId);
    const { error } = await admin.from("businesses").delete().eq("id", businessId);
    if (error) throw error;
  }
  if (userId) await admin.auth.admin.deleteUser(userId).catch(() => {});
}

async function main() {
  try {
    await check("pounds to pence rejects bad input and avoids float drift", () => {
      assert(poundsInputToPence("2.5") === 250, "2.5");
      assert(poundsInputToPence("2.50") === 250, "2.50");
      assert(poundsInputToPence("0.10") === 10, "0.10");
      assert(poundsInputToPence("0.20") === 20, "0.20");
      assert(poundsInputToPence("0.10")! + poundsInputToPence("0.20")! === 30, "0.10+0.20");
      assert(poundsInputToPence("2,50") === null, "comma rejected");
      assert(poundsInputToPence("-1") === null, "negative");
      assert(poundsInputToPence("") === null, "empty");
      assert(poundsInputToPence("2.555") === null, "too many decimals");
      assert(parseReceiveQuantity("3") === 3, "qty");
      assert(parseReceiveQuantity("0") === null, "qty zero");
    });

    await check("preview uses the same average helper", () => {
      const cases = [
        { stock: 0, avg: null, qty: 4, cost: 250 },
        { stock: 10, avg: 100, qty: 10, cost: 200 },
        { stock: 1, avg: 100, qty: 2, cost: 101 },
        { stock: 0, avg: 400, qty: 3, cost: 150 },
        { stock: 12, avg: 240, qty: 20, cost: 216 },
        { stock: 5, avg: null, qty: 2, cost: 80 },
      ];
      for (const row of cases) {
        const preview = receivePreview({
          stock: row.stock,
          avgCostPence: row.avg,
          quantity: row.qty,
          unitCostPence: row.cost,
        });
        const helper = nextAverageCostPence(row.stock, row.avg, row.qty, row.cost);
        assert(preview.avgAfter === helper, `helper ${preview.avgAfter} ${helper}`);
        assert(preview.stockAfter === row.stock + row.qty, "stock");
      }
    });

    if (slug === PILOT_SLUG) throw new Error("refusing pilot");
    const { data: created, error: uErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (uErr) throw uErr;
    userId = created.user.id;
    const { data: business, error: bErr } = await admin
      .from("businesses")
      .insert({
        owner_user_id: userId,
        name: `ZZ-TEST-RECVUI-${tag}`,
        slug,
        stripe_subscription_status: "active",
        whatsapp_phone_e164: "+447700912001",
      })
      .select("id")
      .single();
    if (bErr) throw bErr;
    businessId = business.id as string;

    const seller = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const { error: sErr } = await seller.auth.signInWithPassword({ email, password });
    if (sErr) throw sErr;

    await check("preview average matches the database for 6 cases", async () => {
      const cases = [
        { stock: 0, avg: null as number | null, qty: 4, cost: 250 },
        { stock: 10, avg: 100, qty: 10, cost: 200 },
        { stock: 1, avg: 100, qty: 2, cost: 101 },
        { stock: 0, avg: 400, qty: 3, cost: 150 },
        { stock: 12, avg: 240, qty: 20, cost: 216 },
        { stock: 7, avg: 333, qty: 5, cost: 410 },
      ];
      for (const [index, row] of cases.entries()) {
        const { data: product, error } = await admin
          .from("products")
          .insert({
            business_id: businessId,
            name: `ZZ RecvUi ${index}`,
            price_pence: 1000,
            active: true,
          })
          .select("id")
          .single();
        if (error) throw error;
        const insert: Record<string, unknown> = {
          business_id: businessId,
          product_id: product.id,
          label: "Default",
          stock_quantity: row.stock,
          reserved_quantity: 0,
          track_inventory: true,
        };
        if (row.avg !== null) insert.avg_cost_pence = row.avg;
        const { data: variant, error: vErr } = await admin
          .from("product_variants")
          .insert(insert)
          .select("id")
          .single();
        if (vErr) throw vErr;
        const preview = receivePreview({
          stock: row.stock,
          avgCostPence: row.avg,
          quantity: row.qty,
          unitCostPence: row.cost,
        });
        const sql = await receiveStock(seller, {
          variantId: variant.id as string,
          quantity: row.qty,
          unitCostPence: row.cost,
        });
        assert(
          sql.avgCostPence === preview.avgAfter && sql.stockAfter === preview.stockAfter,
          `case ${index}: sql ${sql.avgCostPence}/${sql.stockAfter} preview ${preview.avgAfter}/${preview.stockAfter}`,
        );
      }
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    try {
      await cleanup();
    } catch (err) {
      results.push(false);
      console.error(`FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    }
    const { data: leftover } = await admin.from("businesses").select("slug").eq("slug", slug);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  leftover shop");
    }
    const passed = results.filter(Boolean).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
    process.exit(failed ? 1 : 0);
  }
}

void main();
