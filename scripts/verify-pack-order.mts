/**
 * Step 34b-1 — packed marker + seller-confirmed parcels.
 * Throwaway ZZ-TEST-PACK-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Pure checks always; DB checks skip
 * until migration 20261220160000_order_packed.sql is applied.
 *
 *   npx --yes tsx scripts/verify-pack-order.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { londonClock } from "../src/lib/orders/delivery-estimate.ts";
import { dispatchOrder } from "../src/lib/orders/dispatch-order.ts";
import {
  isDispatchOverdue,
  listToPackOrders,
  packAll,
  packOrder,
  packingExceedsQuote,
  unpackOrder,
  validateSellerParcels,
} from "../src/lib/orders/pack-order.ts";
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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-PACK-${tag}`;
const QUOTE = [{ size: "small", weightGrams: 500, units: 1 }];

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

function shiftYmd(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map((part) => Number.parseInt(part, 10));
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function sameParcels(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-pack-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-pack-${tag}-${suffix}@example.com`;
  const password = `ZzPack-${tag}!aA1`;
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

async function columnsReady(): Promise<boolean> {
  const { error } = await admin.from("orders").select("packed_at, packed_parcels").limit(1);
  if (error) {
    console.warn("DB orders.packed_at missing — apply migration.", error.message);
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
      name: "Pack Buyer",
      preferred_language: "en",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function createOrder(
  businessId: string,
  customerId: string,
  opts: {
    status?: string;
    deliveryMethod?: string | null;
    dispatchBy?: string | null;
    parcels?: unknown;
  } = {},
) {
  const { data, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-PK${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: opts.status ?? "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.deliveryMethod ?? "delivery",
      delivery_fee_pence: opts.deliveryMethod === "collect" ? 0 : 350,
      delivery_parcels: opts.parcels === undefined ? QUOTE : opts.parcels,
      dispatch_by: opts.dispatchBy ?? null,
    })
    .select("id, order_ref, status, delivery_method, packed_at, packed_parcels, delivery_parcels")
    .single();
  if (error) throw error;
  return data;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select("id, status, packed_at, packed_parcels, delivery_parcels")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 1;

  try {
    const valid = validateSellerParcels([{ size: "medium", weightGrams: 800 }]);
    if (valid.ok) pass("seller parcels: valid medium 800g accepted");
    else fail("valid parcels", valid.error);

    for (const [name, raw] of [
      ["0 g", [{ size: "small", weightGrams: 0 }]],
      ["30001 g", [{ size: "small", weightGrams: 30001 }]],
      ["bad size", [{ size: "huge", weightGrams: 500 }]],
      ["0 parcels", []],
      [
        "11 parcels",
        Array.from({ length: 11 }, () => ({ size: "small", weightGrams: 100 })),
      ],
    ] as const) {
      const got = validateSellerParcels(raw);
      if (!got.ok) pass(`seller parcels reject ${name}`, got.error);
      else fail(`seller parcels should reject ${name}`);
    }

    if (
      packingExceedsQuote(
        [{ size: "small", weightGrams: 500 }],
        [{ size: "large", weightGrams: 500 }],
      ) &&
      packingExceedsQuote(
        [{ size: "small", weightGrams: 500 }],
        [{ size: "small", weightGrams: 800 }],
      ) &&
      !packingExceedsQuote(
        [{ size: "small", weightGrams: 500 }],
        [{ size: "small", weightGrams: 400 }],
      )
    ) {
      pass("bigger/heavier note compares size class and weight");
    } else fail("packingExceedsQuote");

    const today = londonClock(new Date()).ymd;
    if (
      isDispatchOverdue(shiftYmd(today, -1), today) &&
      !isDispatchOverdue(today, today)
    ) {
      pass("overdue is dispatch_by before today Europe/London");
    } else fail("overdue helper");

    if (!(await columnsReady())) {
      skipped.push(
        "DB pack checks skipped until 20261220160000_order_packed.sql is applied",
      );
    } else {
      const shopA = await createShop("a");
      const shopB = await createShop("b");
      shops.push(shopA, shopB);
      const clientA = await signIn(shopA);
      const customerA = await createCustomer(shopA.businessId);
      const customerB = await createCustomer(shopB.businessId);

      const paid = await createOrder(shopA.businessId, customerA, {
        dispatchBy: today,
      });
      const packedDefault = await packOrder({
        supabase: clientA,
        orderId: paid.id as string,
      });
      const afterDefault = await readOrder(paid.id as string);
      if (
        packedDefault.ok &&
        afterDefault?.packed_at &&
        sameParcels(afterDefault.packed_parcels, afterDefault.delivery_parcels) &&
        afterDefault.status === "PAID"
      ) {
        pass("pack PAID delivery with quote parcels", String(afterDefault.packed_at));
      } else {
        fail(
          "pack default quote",
          JSON.stringify({ packedDefault, afterDefault }),
        );
      }

      const edited = await createOrder(shopA.businessId, customerA, {
        dispatchBy: today,
      });
      const editedParcels = [{ size: "medium", weightGrams: 900 }];
      const packedEdited = await packOrder({
        supabase: clientA,
        orderId: edited.id as string,
        parcels: editedParcels,
      });
      const afterEdited = await readOrder(edited.id as string);
      if (packedEdited.ok && sameParcels(afterEdited?.packed_parcels, editedParcels)) {
        pass("pack with seller-edited parcels stores the edit");
      } else fail("pack edited parcels", JSON.stringify({ packedEdited, afterEdited }));

      const invalidTarget = await createOrder(shopA.businessId, customerA, {
        dispatchBy: today,
      });
      let invalidOk = true;
      for (const raw of [
        [{ size: "small", weightGrams: 0 }],
        [{ size: "small", weightGrams: 30001 }],
        [{ size: "huge", weightGrams: 500 }],
        [],
        Array.from({ length: 11 }, () => ({ size: "small", weightGrams: 100 })),
      ]) {
        const rejected = await packOrder({
          supabase: clientA,
          orderId: invalidTarget.id as string,
          parcels: raw,
        });
        const still = await readOrder(invalidTarget.id as string);
        if (rejected.ok || still?.packed_at || still?.packed_parcels) {
          invalidOk = false;
          fail("invalid parcels stored or accepted", JSON.stringify({ raw, rejected, still }));
        }
      }
      if (invalidOk) pass("invalid parcels rejected and nothing stored");

      const collect = await createOrder(shopA.businessId, customerA, {
        deliveryMethod: "collect",
        parcels: null,
      });
      const collectPack = await packOrder({
        supabase: clientA,
        orderId: collect.id as string,
      });
      if (!collectPack.ok && /collect/i.test(collectPack.error)) {
        pass("collect order rejected", collectPack.error);
      } else fail("collect pack", JSON.stringify(collectPack));

      const unpaid = await createOrder(shopA.businessId, customerA, {
        status: "AWAITING_PAYMENT",
        dispatchBy: today,
      });
      const unpaidPack = await packOrder({
        supabase: clientA,
        orderId: unpaid.id as string,
      });
      if (!unpaidPack.ok && /AWAITING_PAYMENT|status/i.test(unpaidPack.error)) {
        pass("unpaid order rejected", unpaidPack.error);
      } else fail("unpaid pack", JSON.stringify(unpaidPack));

      const dispatched = await createOrder(shopA.businessId, customerA, {
        status: "DISPATCHED",
        dispatchBy: today,
      });
      const dispatchedPack = await packOrder({
        supabase: clientA,
        orderId: dispatched.id as string,
      });
      if (!dispatchedPack.ok && /dispatch/i.test(dispatchedPack.error)) {
        pass("dispatched order rejected", dispatchedPack.error);
      } else fail("dispatched pack", JSON.stringify(dispatchedPack));

      const firstPackAt = afterDefault?.packed_at;
      const again = await packOrder({
        supabase: clientA,
        orderId: paid.id as string,
      });
      const afterAgain = await readOrder(paid.id as string);
      if (
        again.ok &&
        again.action === "noop" &&
        afterAgain?.packed_at === firstPackAt
      ) {
        pass("packing twice is a no-op");
      } else fail("pack twice", JSON.stringify({ again, afterAgain }));

      const unpacked = await unpackOrder({
        supabase: clientA,
        orderId: paid.id as string,
      });
      const afterUnpack = await readOrder(paid.id as string);
      if (
        unpacked.ok &&
        afterUnpack?.packed_at == null &&
        afterUnpack?.packed_parcels == null
      ) {
        pass("unpack clears packed_at and packed_parcels");
      } else fail("unpack", JSON.stringify({ unpacked, afterUnpack }));

      const unpackDispatched = await unpackOrder({
        supabase: clientA,
        orderId: dispatched.id as string,
      });
      if (!unpackDispatched.ok && /dispatch|PAID|status/i.test(unpackDispatched.error)) {
        pass("unpack of a dispatched order rejected", unpackDispatched.error);
      } else fail("unpack dispatched", JSON.stringify(unpackDispatched));

      const allA = await createOrder(shopA.businessId, customerA, {
        dispatchBy: shiftYmd(today, 1),
      });
      const allB = await createOrder(shopA.businessId, customerA, {
        dispatchBy: shiftYmd(today, 2),
      });
      const already = await createOrder(shopA.businessId, customerA, {
        dispatchBy: today,
      });
      await packOrder({ supabase: clientA, orderId: already.id as string });
      const mix = await packAll({
        supabase: clientA,
        orderIds: [
          allA.id as string,
          allB.id as string,
          already.id as string,
          collect.id as string,
          unpaid.id as string,
          dispatched.id as string,
        ],
      });
      const reasons = mix.ok
        ? mix.skippedOrders.map((row) => row.reason).join(" | ")
        : "";
      if (
        mix.ok &&
        mix.packed === 2 &&
        mix.skipped === 4 &&
        /already packed/i.test(reasons) &&
        /collect/i.test(reasons) &&
        /AWAITING_PAYMENT|status/i.test(reasons) &&
        /dispatch/i.test(reasons)
      ) {
        pass("packAll mix packed/skipped with reasons", reasons);
      } else fail("packAll mix", JSON.stringify(mix));

      const againAll = await packAll({
        supabase: clientA,
        orderIds: [allA.id as string, allB.id as string],
      });
      if (againAll.ok && againAll.packed === 0 && againAll.skipped === 2) {
        pass("already packed orders are not double counted");
      } else fail("packAll recount", JSON.stringify(againAll));

      const other = await createOrder(shopB.businessId, customerB, {
        dispatchBy: today,
      });
      const cross = await packOrder({
        supabase: clientA,
        orderId: other.id as string,
      });
      const otherAfter = await readOrder(other.id as string);
      if (!cross.ok && otherAfter?.packed_at == null) {
        pass("another shop's order cannot be packed", cross.error);
      } else fail("RLS pack", JSON.stringify({ cross, otherAfter }));

      const toDispatch = await createOrder(shopA.businessId, customerA, {
        dispatchBy: today,
      });
      await packOrder({ supabase: clientA, orderId: toDispatch.id as string });
      const stillPaid = await readOrder(toDispatch.id as string);
      if (stillPaid?.status === "PAID" && stillPaid.packed_at) {
        pass("status stays PAID after packing");
      } else fail("status after pack", JSON.stringify(stillPaid));

      const dispatchedPacked = await dispatchOrder(clientA, toDispatch.id as string, {
        trackingNumber: "ZZPACK123",
        carrier: "TestPost",
      });
      const afterDispatch = await readOrder(toDispatch.id as string);
      if (
        dispatchedPacked.action === "dispatched" &&
        afterDispatch?.status === "DISPATCHED" &&
        afterDispatch.packed_at
      ) {
        pass("dispatch still works on a packed order");
      } else {
        fail("dispatch packed", JSON.stringify({ dispatchedPacked, afterDispatch }));
      }

      const soon = await createOrder(shopA.businessId, customerA, {
        dispatchBy: shiftYmd(today, 1),
      });
      const later = await createOrder(shopA.businessId, customerA, {
        dispatchBy: shiftYmd(today, 3),
      });
      const overdue = await createOrder(shopA.businessId, customerA, {
        dispatchBy: shiftYmd(today, -1),
      });
      const listed = await listToPackOrders(clientA, shopA.businessId, today);
      const ids = listed.ok ? listed.orders.map((row) => row.id) : [];
      const overdueRow = listed.ok
        ? listed.orders.find((row) => row.id === overdue.id)
        : null;
      const soonIdx = ids.indexOf(soon.id as string);
      const laterIdx = ids.indexOf(later.id as string);
      const overdueIdx = ids.indexOf(overdue.id as string);
      const excluded =
        !ids.includes(collect.id as string) &&
        !ids.includes(unpaid.id as string) &&
        !ids.includes(dispatched.id as string) &&
        !ids.includes(already.id as string) &&
        !ids.includes(edited.id as string);
      if (
        listed.ok &&
        excluded &&
        overdueIdx >= 0 &&
        soonIdx > overdueIdx &&
        laterIdx > soonIdx &&
        overdueRow?.overdue === true
      ) {
        pass("To pack query: unpaid/collect/packed excluded, ordered, overdue flagged");
      } else {
        fail("to pack query", JSON.stringify({ listed, soonIdx, laterIdx, overdueIdx }));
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
    console.error("verify-pack-order crashed:", err);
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
