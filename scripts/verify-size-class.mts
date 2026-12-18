/**
 * Step 32a — Product size classes + Copalla delivery rates.
 * Throwaway ZZ-TEST-SIZE-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Pure quote checks always; DB checks need migration.
 *
 *   npx --yes tsx scripts/verify-size-class.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildDraftConfirmationText } from "../src/lib/orders/create-draft-order.ts";
import {
  orderDeliveryPersistFields,
  parseShopDeliverySettings,
  type ShopDeliverySettings,
} from "../src/lib/orders/delivery-options.ts";
import {
  DELIVERY_RATES,
  deliveryQuote,
  orderSizeClass,
  parseSizeClass,
  type SizeClass,
} from "../src/lib/orders/delivery-rates.ts";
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
const NAME = `ZZ-TEST-SIZE-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
};

const results: Array<{ ok: boolean; name: string }> = [];

function pass(name: string) {
  results.push({ ok: true, name });
  console.log(`PASS  ${name}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

const shopOn: ShopDeliverySettings = {
  collectEnabled: true,
  deliveryEnabled: true,
  deliveryStandardPence: 9999,
  freeThresholdPence: 5000,
};
const shopAlwaysFree: ShopDeliverySettings = {
  ...shopOn,
  freeThresholdPence: 0,
};
const shopNeverFree: ShopDeliverySettings = {
  ...shopOn,
  freeThresholdPence: null,
};
const shopDeliveryOff: ShopDeliverySettings = {
  ...shopOn,
  deliveryEnabled: false,
};

async function createShop(): Promise<Shop> {
  const slug = `zz-test-size-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-size-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzSize-${tag}!aA1`,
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
      delivery_free_threshold_pence: 5000,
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
  const { data: products } = await admin
    .from("products")
    .select("id")
    .eq("business_id", shop.businessId);
  const productIds = (products ?? []).map((p) => p.id as string);
  if (productIds.length) {
    await admin
      .from("product_variants")
      .delete()
      .in("product_id", productIds);
    await admin.from("products").delete().in("id", productIds);
  }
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
  const { error } = await admin.from("products").select("size_class").limit(1);
  if (error) {
    console.warn(
      "DB size_class column missing — apply migration 20261218220000_product_size_class.sql for DB assertions.",
      error.message,
    );
    return false;
  }
  const { error: orderErr } = await admin
    .from("orders")
    .select("delivery_size_class, delivery_courier_cost_pence")
    .limit(1);
  if (orderErr) {
    console.warn(
      "DB order size/courier columns missing — apply migration.",
      orderErr.message,
    );
    return false;
  }
  return true;
}

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  let exitCode = 1;

  try {
    // --- Pure quote per size (4 cases) ---
    for (const size of Object.keys(DELIVERY_RATES) as SizeClass[]) {
      const expected = DELIVERY_RATES[size];
      const quote = deliveryQuote(size, 1000, {
        deliveryEnabled: true,
        freeThresholdPence: null,
      });
      if (
        quote &&
        quote.buyerFeePence === expected.buyerFeePence &&
        quote.courierCostPence === expected.courierCostPence
      ) {
        pass(
          `quote ${size} buyer=${expected.buyerFeePence} courier=${expected.courierCostPence}`,
        );
      } else {
        fail(`quote ${size}`, JSON.stringify(quote));
      }
    }

    // Mixed order → largest wins
    const mixed = orderSizeClass([
      { size_class: "letter" },
      { size_class: "medium" },
      { size_class: "small" },
    ]);
    if (mixed === "medium") pass("mixed order uses largest size (medium)");
    else fail("mixed order largest", `got ${mixed}`);

    // Threshold met → buyer 0, courier recorded
    const freeQuote = deliveryQuote("small", 5000, {
      deliveryEnabled: true,
      freeThresholdPence: 5000,
    });
    if (
      freeQuote &&
      freeQuote.buyerFeePence === 0 &&
      freeQuote.courierCostPence === DELIVERY_RATES.small.courierCostPence
    ) {
      pass("threshold met → buyer fee 0, courier cost recorded");
    } else {
      fail("threshold met", JSON.stringify(freeQuote));
    }

    // Threshold 0 → always free
    const always = deliveryQuote("large", 1, {
      deliveryEnabled: true,
      freeThresholdPence: 0,
    });
    if (always && always.buyerFeePence === 0 && always.courierCostPence === 690) {
      pass("threshold 0 → always free (courier stays)");
    } else {
      fail("threshold 0", JSON.stringify(always));
    }

    // null → never free
    const never = deliveryQuote("letter", 99999, {
      deliveryEnabled: true,
      freeThresholdPence: null,
    });
    if (never && never.buyerFeePence === 299) {
      pass("threshold null → never free");
    } else {
      fail("threshold null", JSON.stringify(never));
    }

    // Delivery disabled → no quote
    const off = deliveryQuote("small", 1000, {
      deliveryEnabled: false,
      freeThresholdPence: null,
    });
    if (off === null) pass("delivery disabled → no quote");
    else fail("delivery disabled", JSON.stringify(off));

    // WhatsApp summary total = goods + quoted delivery (small = 449)
    const goods = 3000;
    const summary = buildDraftConfirmationText(
      [
        {
          productName: "Test Tea",
          variantLabel: null,
          quantity: 1,
          unitPricePence: goods,
          sizeClass: "small",
        },
      ],
      goods,
      "en",
      shopNeverFree,
      "delivery",
      "small",
    );
    const expectedTotal = formatPence(goods + DELIVERY_RATES.small.buyerFeePence);
    if (
      summary.includes("Goods: £30.00") &&
      summary.includes("Delivery £4.49") &&
      summary.includes(`Total to pay: ${expectedTotal}`)
    ) {
      pass("WhatsApp summary total = goods + quoted delivery");
    } else {
      fail("WhatsApp summary", summary);
    }

    // Collect persist fields
    const collectFields = orderDeliveryPersistFields({
      settings: shopOn,
      goodsTotalPence: 3000,
      sizeClass: "large",
      method: "collect",
    });
    if (
      collectFields.delivery_fee_pence === 0 &&
      collectFields.delivery_size_class === null &&
      collectFields.delivery_courier_cost_pence === 0
    ) {
      pass("collect order fields: fee 0, size null, courier 0");
    } else {
      fail("collect fields", JSON.stringify(collectFields));
    }

    // parseSizeClass default
    if (parseSizeClass(undefined) === "small" && parseSizeClass("nope") === "small") {
      pass("parseSizeClass defaults to small");
    } else {
      fail("parseSizeClass default");
    }

    // parseShopDeliverySettings still works without using seller price
    const parsed = parseShopDeliverySettings({
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      delivery_standard_pence: 1234,
      delivery_free_threshold_pence: null,
    });
    const ignoredSellerPrice = deliveryQuote("small", 100, {
      deliveryEnabled: parsed.deliveryEnabled,
      freeThresholdPence: parsed.freeThresholdPence,
    });
    if (
      ignoredSellerPrice &&
      ignoredSellerPrice.buyerFeePence === 449 &&
      ignoredSellerPrice.buyerFeePence !== 1234
    ) {
      pass("seller delivery_standard_pence ignored in quote");
    } else {
      fail("seller price ignored", JSON.stringify(ignoredSellerPrice));
    }

    // Free threshold fields via persist helper
    const freeFields = orderDeliveryPersistFields({
      settings: shopAlwaysFree,
      goodsTotalPence: 100,
      sizeClass: "medium",
      method: "delivery",
    });
    if (
      freeFields.delivery_fee_pence === 0 &&
      freeFields.delivery_size_class === "medium" &&
      freeFields.delivery_courier_cost_pence === 585
    ) {
      pass("persist delivery free: fee 0, size+courier kept");
    } else {
      fail("persist free delivery", JSON.stringify(freeFields));
    }

    // --- DB checks (need migration applied by operator) ---
    const ready = await columnsReady();
    if (!ready) {
      console.log(
        "SKIP  DB assertions until migration 20261218220000_product_size_class.sql is applied",
      );
    } else {
      shop = await createShop();
      const { data: product, error: pErr } = await admin
        .from("products")
        .insert({
          business_id: shop.businessId,
          name: `Size default ${tag}`,
          price_pence: 1000,
          active: true,
        })
        .select("id, size_class")
        .single();
      if (pErr) throw pErr;
      if (product.size_class === "small") {
        pass("existing/new products default to 'small'");
      } else {
        fail("product default size_class", String(product.size_class));
      }

      const { data: variant, error: vErr } = await admin
        .from("product_variants")
        .insert({
          product_id: product.id,
          business_id: shop.businessId,
          label: null,
          stock_quantity: 10,
          reserved_quantity: 0,
          track_inventory: false,
          weight_grams: 200,
        })
        .select("id")
        .single();
      if (vErr) throw vErr;

      const { data: customer, error: cErr } = await admin
        .from("customers")
        .insert({
          business_id: shop.businessId,
          phone_e164: `+4477009${String(
            Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) %
              100000,
          ).padStart(5, "0")}`,
          name: "Size Buyer",
        })
        .select("id")
        .single();
      if (cErr) throw cErr;

      const collectPersist = orderDeliveryPersistFields({
        settings: shopOn,
        goodsTotalPence: 1000,
        sizeClass: "small",
        method: "collect",
      });
      const orderRef = `TF-SZ${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
      const { data: order, error: oErr } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          order_ref: orderRef,
          status: "PENDING_CONFIRMATION",
          total_pence: 1000,
          channel: "whatsapp",
          delivery_method: "collect",
          delivery_fee_pence: collectPersist.delivery_fee_pence,
          delivery_size_class: collectPersist.delivery_size_class,
          delivery_courier_cost_pence:
            collectPersist.delivery_courier_cost_pence,
        })
        .select(
          "id, delivery_fee_pence, delivery_size_class, delivery_courier_cost_pence",
        )
        .single();
      if (oErr) throw oErr;

      await admin.from("order_items").insert({
        order_id: order.id,
        business_id: shop.businessId,
        product_variant_id: variant.id,
        quantity: 1,
        unit_price_pence: 1000,
      });

      if (
        order.delivery_fee_pence === 0 &&
        order.delivery_size_class === null &&
        order.delivery_courier_cost_pence === 0
      ) {
        pass("collect order stored fee 0 and null size");
      } else {
        fail("collect order stored", JSON.stringify(order));
      }

      // Delivery order with large size
      await admin
        .from("products")
        .update({ size_class: "large" })
        .eq("id", product.id);
      const delFields = orderDeliveryPersistFields({
        settings: shopNeverFree,
        goodsTotalPence: 1000,
        sizeClass: "large",
        method: "delivery",
      });
      const orderRef2 = `TF-SZ${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
      const { data: order2, error: o2Err } = await admin
        .from("orders")
        .insert({
          business_id: shop.businessId,
          customer_id: customer.id,
          order_ref: orderRef2,
          status: "PENDING_CONFIRMATION",
          total_pence: 1000,
          channel: "whatsapp",
          delivery_method: "delivery",
          delivery_fee_pence: delFields.delivery_fee_pence,
          delivery_size_class: delFields.delivery_size_class,
          delivery_courier_cost_pence: delFields.delivery_courier_cost_pence,
        })
        .select(
          "delivery_fee_pence, delivery_size_class, delivery_courier_cost_pence",
        )
        .single();
      if (o2Err) throw o2Err;
      if (
        order2.delivery_fee_pence === 899 &&
        order2.delivery_size_class === "large" &&
        order2.delivery_courier_cost_pence === 690
      ) {
        pass("delivery order stores fee, size_class, courier cost");
      } else {
        fail("delivery order stored", JSON.stringify(order2));
      }
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`);
    console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("verify-size-class crashed:", err);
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
  process.exit(exitCode);
}

function formatPence(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

main();
