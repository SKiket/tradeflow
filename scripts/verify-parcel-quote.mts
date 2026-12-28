/**
 * Step 33a — weight + multi-parcel delivery quote.
 * Throwaway ZZ-TEST-PARCEL-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Pure checks always; DB checks skip until migration.
 *
 *   npx --yes tsx scripts/verify-parcel-quote.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildDraftConfirmationText } from "../src/lib/orders/create-draft-order.ts";
import {
  orderDeliveryPersistFields,
  type ShopDeliverySettings,
} from "../src/lib/orders/delivery-options.ts";
import {
  DELIVERY_RATES,
  deliveryQuote,
} from "../src/lib/orders/delivery-rates.ts";
import {
  largestParcelSize,
  packParcels,
  type PackedParcel,
} from "../src/lib/orders/parcel-packing.ts";
import {
  freeDeliveryCourierCostForPayout,
  sellerTransferPence,
} from "../src/lib/orders/seller-payout.ts";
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
const NAME = `ZZ-TEST-PARCEL-${tag}`;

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

const shopNeverFree: ShopDeliverySettings = {
  collectEnabled: true,
  deliveryEnabled: true,
  deliveryStandardPence: 9999,
  freeThresholdPence: null,
};
const shopFreeAt: ShopDeliverySettings = {
  ...shopNeverFree,
  freeThresholdPence: 5000,
};
const shopDeliveryOff: ShopDeliverySettings = {
  ...shopNeverFree,
  deliveryEnabled: false,
};

function sizes(parcels: PackedParcel[]): string[] {
  return parcels.map((p) => p.size);
}

function expectPack(
  name: string,
  items: Parameters<typeof packParcels>[0],
  expected: string[],
) {
  const packed = packParcels(items);
  if (!packed.ok) {
    fail(name, `too_heavy`);
    return;
  }
  const got = sizes(packed.parcels);
  if (JSON.stringify(got) === JSON.stringify(expected)) pass(name);
  else fail(name, `got ${JSON.stringify(got)}`);
}

async function createShop(): Promise<Shop> {
  const slug = `zz-test-parcel-${tag}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-parcel-${tag}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzParcel-${tag}!aA1`,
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
    await admin.from("product_variants").delete().in("product_id", productIds);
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
  const { error } = await admin.from("products").select("weight_grams").limit(1);
  if (error) {
    console.warn("DB products.weight_grams missing — apply migration.", error.message);
    return false;
  }
  const { error: orderErr } = await admin
    .from("orders")
    .select("delivery_parcels")
    .limit(1);
  if (orderErr) {
    console.warn("DB orders.delivery_parcels missing — apply migration.", orderErr.message);
    return false;
  }
  return true;
}

async function main() {
  const started = Date.now();
  let shop: Shop | null = null;
  let exitCode = 1;

  try {
    expectPack("1 small → [small]", [{ sizeClass: "small", quantity: 1 }], [
      "small",
    ]);
    expectPack("2 letters → [letter]", [{ sizeClass: "letter", quantity: 2 }], [
      "letter",
    ]);
    expectPack("3 letters → [small]", [{ sizeClass: "letter", quantity: 3 }], [
      "small",
    ]);
    expectPack("7 small → [large]", [{ sizeClass: "small", quantity: 7 }], [
      "large",
    ]);
    expectPack(
      "10 small → [large, medium]",
      [{ sizeClass: "small", quantity: 10 }],
      ["large", "medium"],
    );
    expectPack(
      "1 large + 2 small → [large, medium]",
      [
        { sizeClass: "large", quantity: 1 },
        { sizeClass: "small", quantity: 2 },
      ],
      ["large", "medium"],
    );
    expectPack(
      "1 medium + 1 small → [large] (16 pts)",
      [
        { sizeClass: "medium", quantity: 1 },
        { sizeClass: "small", quantity: 1 },
      ],
      ["large"],
    );

    const mixed = packParcels([
      { sizeClass: "letter", quantity: 2, weightGrams: null },
      { sizeClass: "medium", quantity: 1, weightGrams: null },
    ]);
    if (mixed.ok && mixed.parcels.length >= 1) {
      pass(`mixed sizes packs (${sizes(mixed.parcels).join(",")})`);
    } else fail("mixed sizes", JSON.stringify(mixed));

    const heavySmalls = packParcels([
      { sizeClass: "small", quantity: 4, weightGrams: 800 },
    ]);
    if (
      heavySmalls.ok &&
      heavySmalls.parcels.length === 1 &&
      heavySmalls.parcels[0].size === "large" &&
      heavySmalls.parcels[0].weightGrams === 3200
    ) {
      pass("4 small @ 800g → large (weight + 16 pts)");
    } else fail("weight-forced upsizing 4x800", JSON.stringify(heavySmalls));

    const twoLettersHeavy = packParcels([
      { sizeClass: "letter", quantity: 2, weightGrams: 400 },
    ]);
    if (
      twoLettersHeavy.ok &&
      twoLettersHeavy.parcels.length === 1 &&
      twoLettersHeavy.parcels[0].size === "small" &&
      twoLettersHeavy.parcels[0].weightGrams === 800
    ) {
      pass("2 letters @ 400g → small (800g > letter max 750)");
    } else fail("letter pair weight upsize", JSON.stringify(twoLettersHeavy));

    const extraByWeight = packParcels([
      { sizeClass: "medium", quantity: 2, weightGrams: 8000 },
    ]);
    if (
      extraByWeight.ok &&
      extraByWeight.parcels.length === 2 &&
      extraByWeight.parcels.every((p) => p.size === "medium" && p.weightGrams === 8000)
    ) {
      pass("2 medium @ 8000g → [medium, medium] (each under 15000g)");
    } else fail("weight-forced extra parcel", JSON.stringify(extraByWeight));

    const letterOver = packParcels([
      { sizeClass: "letter", quantity: 1, weightGrams: 800 },
    ]);
    if (
      letterOver.ok &&
      letterOver.parcels[0]?.size === "small" &&
      letterOver.parcels[0]?.weightGrams === 800
    ) {
      pass("1 letter @ 800g → small (letter max 750g)");
    } else fail("letter weight upsize", JSON.stringify(letterOver));

    const tooHeavy = packParcels([
      { sizeClass: "large", quantity: 1, weightGrams: 15001 },
    ]);
    if (!tooHeavy.ok && tooHeavy.reason === "too_heavy") {
      pass("unit > 15000g → too_heavy");
    } else fail("too_heavy", JSON.stringify(tooHeavy));

    const nothingFits = packParcels([
      { sizeClass: "large", quantity: 1, weightGrams: 400, fitsDelivery: false },
    ]);
    if (!nothingFits.ok && nothingFits.reason === "too_heavy") {
      pass("product that fits no class is not packed for delivery");
    } else fail("nothing fits packing", JSON.stringify(nothingFits));

    const expanded = packParcels([{ sizeClass: "letter", quantity: 2 }]);
    if (expanded.ok && expanded.parcels[0]?.units === 2) {
      pass("quantity expansion: 2 letters → 2 units");
    } else fail("quantity expansion", JSON.stringify(expanded));

    const nullWeight = packParcels([
      { sizeClass: "small", quantity: 1, weightGrams: null },
    ]);
    if (nullWeight.ok && nullWeight.parcels[0]?.weightGrams === 500) {
      pass("null weight uses small default 500g");
    } else fail("null weight default", JSON.stringify(nullWeight));

    const twoParcelPack = packParcels([
      { sizeClass: "small", quantity: 10 },
    ]);
    if (!twoParcelPack.ok) {
      fail("10 small pack for quote", "too_heavy");
    } else {
      const quote = deliveryQuote(twoParcelPack.parcels, 1000, {
        deliveryEnabled: true,
        freeThresholdPence: null,
      });
      const expectedBuyer =
        DELIVERY_RATES.large.buyerFeePence + DELIVERY_RATES.medium.buyerFeePence;
      const expectedCourier =
        DELIVERY_RATES.large.courierCostPence +
        DELIVERY_RATES.medium.courierCostPence;
      if (
        quote &&
        quote.buyerFeePence === expectedBuyer &&
        quote.courierCostPence === expectedCourier
      ) {
        pass(
          `quote sums parcels buyer=${expectedBuyer} courier=${expectedCourier}`,
        );
      } else fail("quote sums", JSON.stringify(quote));

      const freeQuote = deliveryQuote(twoParcelPack.parcels, 5000, {
        deliveryEnabled: true,
        freeThresholdPence: 5000,
      });
      if (
        freeQuote &&
        freeQuote.buyerFeePence === 0 &&
        freeQuote.courierCostPence === expectedCourier
      ) {
        pass("free threshold zeroes buyer fee, keeps summed courier");
      } else fail("free threshold multi-parcel", JSON.stringify(freeQuote));
    }

    const wrapped = deliveryQuote("small", 1000, {
      deliveryEnabled: true,
      freeThresholdPence: null,
    });
    if (
      wrapped &&
      wrapped.buyerFeePence === DELIVERY_RATES.small.buyerFeePence
    ) {
      pass("single-size deliveryQuote signature still works");
    } else fail("single-size wrap", JSON.stringify(wrapped));

    const off = deliveryQuote("small", 1000, {
      deliveryEnabled: false,
      freeThresholdPence: null,
    });
    if (off === null) pass("delivery disabled → null");
    else fail("delivery disabled", JSON.stringify(off));

    if (twoParcelPack.ok) {
      const courier =
        DELIVERY_RATES.large.courierCostPence +
        DELIVERY_RATES.medium.courierCostPence;
      const deduction = freeDeliveryCourierCostForPayout({
        method: "delivery",
        buyerDeliveryFeePence: 0,
        courierCostPence: courier,
        goodsTotalPence: 5000,
        deliveryEnabled: true,
        freeThresholdPence: 4000,
      });
      const payout = sellerTransferPence({
        goodsTotalPence: 5000,
        goodsFeePence: 245,
        freeDeliveryCourierCostPence: deduction,
      });
      if (deduction === courier && payout === 5000 - 245 - courier) {
        pass(`seller-payout free delivery deducts summed courier ${courier}`);
      } else {
        fail("seller-payout summed courier", `deduction=${deduction}`);
      }

      const goods = 3000;
      const buyer =
        DELIVERY_RATES.large.buyerFeePence + DELIVERY_RATES.medium.buyerFeePence;
      const summary = buildDraftConfirmationText(
        [
          {
            productName: "Test Tea",
            variantLabel: null,
            quantity: 10,
            unitPricePence: 300,
            sizeClass: "small",
          },
        ],
        goods,
        "en",
        shopNeverFree,
        "delivery",
      );
      const expectedTotal = `£${((goods + buyer) / 100).toFixed(2)}`;
      if (
        summary.includes("Delivery (2 parcels)") &&
        summary.includes(`Total to pay: ${expectedTotal}`)
      ) {
        pass("WhatsApp summary total = goods + quoted 2-parcel delivery");
      } else fail("WhatsApp 2-parcel summary", summary);

      const persist = orderDeliveryPersistFields({
        settings: shopFreeAt,
        goodsTotalPence: 5000,
        sizeClass: largestParcelSize(twoParcelPack.parcels),
        method: "delivery",
        parcels: twoParcelPack.parcels,
      });
      if (
        persist.delivery_fee_pence === 0 &&
        persist.delivery_size_class === "large" &&
        persist.delivery_courier_cost_pence === courier &&
        persist.delivery_parcels?.length === 2
      ) {
        pass("persist 2-parcel free delivery stores parcels + summed courier");
      } else fail("persist 2-parcel", JSON.stringify(persist));
    }

    const collectFields = orderDeliveryPersistFields({
      settings: shopNeverFree,
      goodsTotalPence: 3000,
      sizeClass: "large",
      method: "collect",
    });
    if (
      collectFields.delivery_fee_pence === 0 &&
      collectFields.delivery_size_class === null &&
      collectFields.delivery_courier_cost_pence === 0 &&
      collectFields.delivery_parcels === null
    ) {
      pass("collect order fields: fee 0, size/parcels null, courier 0");
    } else fail("collect fields", JSON.stringify(collectFields));

    const ready = await columnsReady();
    if (!ready) {
      skipped.push(
        "DB persist of products.weight_grams and orders.delivery_parcels until 20261220100000_product_weight_parcels.sql is applied",
      );
      console.log(
        "SKIP  DB assertions until migration 20261220100000_product_weight_parcels.sql is applied",
      );
    } else {
      shop = await createShop();
      const { data: product, error: pErr } = await admin
        .from("products")
        .insert({
          business_id: shop.businessId,
          name: `Parcel ${tag}`,
          price_pence: 1000,
          active: true,
          size_class: "small",
          weight_grams: 800,
        })
        .select("id, weight_grams, size_class")
        .single();
      if (pErr) throw pErr;
      if (product.weight_grams === 800) pass("product stores weight_grams");
      else fail("product weight_grams", String(product.weight_grams));

      const { data: blank, error: bErr } = await admin
        .from("products")
        .insert({
          business_id: shop.businessId,
          name: `Parcel blank ${tag}`,
          price_pence: 1000,
          active: true,
          size_class: "letter",
        })
        .select("id, weight_grams")
        .single();
      if (bErr) throw bErr;
      if (blank.weight_grams == null) pass("blank weight_grams stays null");
      else fail("blank weight", String(blank.weight_grams));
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
    console.error("verify-parcel-quote crashed:", err);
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
