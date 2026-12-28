/**
 * Collection window: collect_by on ready, extend, NULL, tracking.
 * Throwaway ZZ-TEST-COLWIN-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Reserved +447700900xxx only.
 * Column-dependent cases skip until the migration is applied.
 *
 *   npx --yes tsx scripts/verify-collect-window.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { getTemplateDefinition } from "../src/lib/channels/templates/registry.ts";
import { collectReadyMessage } from "../src/lib/orders/collect-details.ts";
import {
  COLLECTION_WINDOW_DAYS,
  collectByFrom,
  extendCollectBy,
  formatCollectBy,
  showCollectByDate,
} from "../src/lib/orders/collect-window.ts";
import { isMissingColumnError } from "../src/lib/orders/delivery-options.ts";
import { markReadyForCollection } from "../src/lib/orders/dispatch-order.ts";
import {
  canExtendCollectBy,
  extendOrderCollectBy,
} from "../src/lib/orders/ready-for-collection.ts";
import { fetchPublicTrackingOrder } from "../src/lib/tracking/public-order.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const SUITE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NONE = { address: null, hours: null, instructions: null };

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

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-COLWIN-${tag}`;
const suiteStarted = Date.now();

type Shop = {
  userId: string;
  email: string;
  businessId: string;
  slug: string;
};

const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: Array<{ caseId: string; name: string; reason: string }> = [];

function pass(caseId: string, name: string, detail = "") {
  results.push({ caseId, ok: true });
  console.log(`PASS  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(caseId: string, name: string, detail = "") {
  results.push({ caseId, ok: false });
  console.error(`FAIL  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(caseId: string, name: string, reason: string) {
  skipped.push({ caseId, name, reason });
  console.warn(`SKIP  ${caseId} ${name} — ${reason}`);
}
function check(caseId: string, name: string, ok: boolean, detail = "") {
  if (ok) pass(caseId, name, detail);
  else fail(caseId, name, detail);
}

async function withCap(caseId: string, name: string, fn: () => unknown) {
  if (Date.now() - suiteStarted >= SUITE_MS) {
    skip(caseId, name, "suite exceeded 5 minutes");
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${name} exceeded ${CHECK_MS}ms`)),
          CHECK_MS,
        );
      }),
    ]);
  } catch (err) {
    fail(caseId, name, err instanceof Error ? err.message : String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let fakePhoneSeq = 860;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

async function columnReady(): Promise<boolean> {
  const { error } = await admin.from("orders").select("collect_by").limit(1);
  if (!error) return true;
  if (isMissingColumnError(error.message, "collect_by")) return false;
  throw error;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-colwin-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-colwin-${tag}-${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzColwin-${tag}!aA1`,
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
      stripe_charges_enabled: false,
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: fakePhone(),
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    email,
    businessId: business.id as string,
    slug: business.slug as string,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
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
  await admin
    .from("inventory_movements")
    .delete()
    .eq("business_id", shop.businessId);
  await admin.from("message_templates").delete().eq("business_id", shop.businessId);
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
  const { error: bizErr } = await admin
    .from("businesses")
    .delete()
    .eq("id", shop.businessId);
  if (bizErr) throw bizErr;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createCustomer(businessId: string, lang: "en" | "fr") {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: `ZZ-TEST-COLWIN ${tag}`,
      preferred_language: lang,
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function createProduct(businessId: string) {
  const { data: product, error } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: "Window Tea",
      price_pence: 500,
      active: true,
    })
    .select("id")
    .single();
  if (error) throw error;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      business_id: businessId,
      product_id: product.id,
      label: "Default",
      stock_quantity: 20,
      reserved_quantity: 0,
      track_inventory: true,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return variant.id as string;
}

async function createOrder(params: {
  shop: Shop;
  customerId: string;
  variantId: string;
  status: string;
  deliveryMethod: "collect" | "delivery";
  readyAt?: string | null;
  collectBy?: string | null;
}) {
  const insert: Record<string, unknown> = {
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    thread_id: randomUUID(),
    channel: "whatsapp",
    status: params.status,
    total_pence: 500,
    order_ref: `TF-CW${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    delivery_method: params.deliveryMethod,
    delivery_fee_pence: params.deliveryMethod === "delivery" ? 350 : 0,
  };
  if (params.readyAt) insert.ready_for_collection_at = params.readyAt;
  if (params.collectBy) insert.collect_by = params.collectBy;
  const { data: order, error } = await admin
    .from("orders")
    .insert(insert)
    .select("id, order_ref, status, delivery_method")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: params.shop.businessId,
    product_variant_id: params.variantId,
    quantity: 1,
    unit_price_pence: 500,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function lastOutbound(customerId: string, orderRef: string) {
  const { data } = await admin
    .from("messages")
    .select("normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(20);
  return (data ?? []).filter((row) =>
    String(row.normalised_text ?? "").includes(orderRef),
  );
}

async function signInClient(email: string): Promise<SupabaseClient> {
  const { data: linkData, error: linkError } =
    await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });
  if (linkError) throw linkError;
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error: verifyError } = await client.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: "email",
  });
  if (verifyError) throw verifyError;
  return client;
}

function daysApart(a: string, b: string): number {
  return Math.abs(new Date(a).getTime() - new Date(b).getTime()) / DAY_MS;
}

async function main() {
  const shops: Shop[] = [];
  try {
    await withCap("b", "extend from future date", () => {
      const now = new Date("2026-12-28T12:00:00.000Z");
      const current = new Date("2027-01-10T12:00:00.000Z");
      const next = extendCollectBy(current, now);
      check(
        "b",
        "extend from future date",
        next.toISOString() === "2027-01-17T12:00:00.000Z",
        next.toISOString(),
      );
    });

    await withCap("c", "extend from past date", () => {
      const now = new Date("2026-12-28T12:00:00.000Z");
      const current = new Date("2026-12-01T12:00:00.000Z");
      const next = extendCollectBy(current, now);
      check(
        "c",
        "extend from past date",
        next.toISOString() === "2027-01-04T12:00:00.000Z",
        next.toISOString(),
      );
    });

    await withCap("d", "NULL handled", () => {
      const readyAt = "2026-12-27T12:00:00.000Z";
      check(
        "d",
        "collectByFrom is ready + 7 days",
        COLLECTION_WINDOW_DAYS === 7 &&
          collectByFrom(readyAt).toISOString() === "2027-01-03T12:00:00.000Z",
      );
      check(
        "d",
        "NULL collect_by is not shown",
        !showCollectByDate({
          deliveryMethod: "collect",
          readyForCollectionAt: readyAt,
          collectBy: null,
        }) &&
          !collectReadyMessage("en", "TF-ABC123", NONE, null).includes(
            "Please collect by",
          ),
      );
      check(
        "d",
        "formatCollectBy Saturday 3 January",
        formatCollectBy("2026-01-03T12:00:00.000Z", "en") ===
          "Saturday 3 January",
        formatCollectBy("2026-01-03T12:00:00.000Z", "en"),
      );
    });

    await withCap("e", "not extendable when collected/cancelled/not collect", () => {
      check(
        "e",
        "ready paid collect can extend",
        canExtendCollectBy({
          status: "PAID",
          deliveryMethod: "collect",
          readyForCollectionAt: "2026-12-28T12:00:00.000Z",
        }),
      );
      check(
        "e",
        "blocked when collected, cancelled, delivery, or not ready",
        !canExtendCollectBy({
          status: "DELIVERED",
          deliveryMethod: "collect",
          readyForCollectionAt: "2026-12-28T12:00:00.000Z",
        }) &&
          !canExtendCollectBy({
            status: "CANCELLED",
            deliveryMethod: "collect",
            readyForCollectionAt: "2026-12-28T12:00:00.000Z",
          }) &&
          !canExtendCollectBy({
            status: "PAID",
            deliveryMethod: "delivery",
            readyForCollectionAt: "2026-12-28T12:00:00.000Z",
          }) &&
          !canExtendCollectBy({
            status: "PAID",
            deliveryMethod: "collect",
            readyForCollectionAt: null,
          }),
      );
    });

    await withCap("f", "buyer line and FR", () => {
      const collectBy = "2026-01-03T12:00:00.000Z";
      const en = collectReadyMessage("en", "TF-ABC123", NONE, collectBy);
      const fr = collectReadyMessage("fr", "TF-ABC123", NONE, collectBy);
      const def = getTemplateDefinition("order_ready_for_collection");
      check(
        "f",
        "EN please collect by",
        en.includes("Please collect by Saturday 3 January.") &&
          en.includes("Reply with the day and time you plan to come."),
        en.replace(/\n/g, " | "),
      );
      check(
        "f",
        "FR please collect by",
        fr.includes("Merci de retirer avant le samedi 3 janvier.") &&
          fr.includes("Répondez avec le jour et l'heure où vous comptez venir."),
        fr.replace(/\n/g, " | "),
      );
      check(
        "f",
        "approved template unchanged",
        def?.bodies.en ===
          "Good news, your order {{1}} is ready to collect. Reply here to arrange a time." &&
          def?.bodies.fr ===
            "Bonne nouvelle, votre commande {{1}} est prête à retirer. Répondez ici pour convenir d'un horaire.",
      );
    });

    await withCap("g", "tracking shows date only when set", () => {
      check(
        "g",
        "shown when set after ready",
        showCollectByDate({
          deliveryMethod: "collect",
          readyForCollectionAt: "2026-12-28T12:00:00.000Z",
          collectBy: "2027-01-04T12:00:00.000Z",
        }),
      );
      check(
        "g",
        "hidden when NULL, not ready, or delivery",
        !showCollectByDate({
          deliveryMethod: "collect",
          readyForCollectionAt: "2026-12-28T12:00:00.000Z",
          collectBy: null,
        }) &&
          !showCollectByDate({
            deliveryMethod: "collect",
            readyForCollectionAt: null,
            collectBy: "2027-01-04T12:00:00.000Z",
          }) &&
          !showCollectByDate({
            deliveryMethod: "delivery",
            readyForCollectionAt: "2026-12-28T12:00:00.000Z",
            collectBy: "2027-01-04T12:00:00.000Z",
          }),
      );
    });

    const hasColumn = await columnReady();
    const skipColumn = "migration 20261228220000_collect_by not applied";

    if (!hasColumn) {
      skip("a", "collect_by set on ready", skipColumn);
      skip("e", "extend rejected on stored collected/cancelled/delivery", skipColumn);
      skip("g", "tracking fetch shows collect_by only when set", skipColumn);
      skip("h", "other shops cannot extend", skipColumn);
    } else {
      const shop = await createShop("a");
      shops.push(shop);
      const variantId = await createProduct(shop.businessId);
      const buyerId = await createCustomer(shop.businessId, "en");

      await withCap("a", "collect_by set on ready", async () => {
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "PAID",
          deliveryMethod: "collect",
        });
        const outcome = await markReadyForCollection(admin, order.id as string);
        const { data: after } = await admin
          .from("orders")
          .select("ready_for_collection_at, collect_by")
          .eq("id", order.id)
          .single();
        const msgs = await lastOutbound(buyerId, order.order_ref as string);
        const text = String(msgs[0]?.normalised_text ?? "");
        const readyAt = String(after?.ready_for_collection_at ?? "");
        const collectBy = String(after?.collect_by ?? "");
        check(
          "a",
          "collect_by set on ready",
          outcome.action === "ready" &&
            Boolean(readyAt) &&
            Boolean(collectBy) &&
            Math.abs(daysApart(collectBy, readyAt) - 7) < 0.01 &&
            text.includes("Please collect by"),
          `ready=${readyAt} collect_by=${collectBy} msg=${text.replace(/\n/g, " | ")}`,
        );
      });

      await withCap("e", "extend rejected on stored orders", async () => {
        const collected = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "DELIVERED",
          deliveryMethod: "collect",
          readyAt: new Date().toISOString(),
          collectBy: collectByFrom(new Date()).toISOString(),
        });
        const cancelled = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "CANCELLED",
          deliveryMethod: "collect",
          readyAt: new Date().toISOString(),
          collectBy: collectByFrom(new Date()).toISOString(),
        });
        const delivery = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "PAID",
          deliveryMethod: "delivery",
        });
        const collectedOut = await extendOrderCollectBy(
          admin,
          collected.id as string,
          shop.businessId,
        );
        const cancelledOut = await extendOrderCollectBy(
          admin,
          cancelled.id as string,
          shop.businessId,
        );
        const deliveryOut = await extendOrderCollectBy(
          admin,
          delivery.id as string,
          shop.businessId,
        );
        check(
          "e",
          "extend rejected on stored collected/cancelled/delivery",
          collectedOut.action === "invalid_status" &&
            cancelledOut.action === "invalid_status" &&
            deliveryOut.action === "not_collect_order",
          `collected=${collectedOut.action} cancelled=${cancelledOut.action} delivery=${deliveryOut.action}`,
        );
      });

      await withCap("g", "tracking fetch collect_by", async () => {
        const withDate = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt: "2026-12-28T12:00:00.000Z",
          collectBy: "2027-01-04T12:00:00.000Z",
        });
        const nullDate = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt: "2026-12-28T12:00:00.000Z",
        });
        const notReady = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "PAID",
          deliveryMethod: "collect",
        });
        const shown = await fetchPublicTrackingOrder(
          withDate.order_ref as string,
        );
        const hiddenNull = await fetchPublicTrackingOrder(
          nullDate.order_ref as string,
        );
        const hiddenReady = await fetchPublicTrackingOrder(
          notReady.order_ref as string,
        );
        check(
          "g",
          "tracking fetch shows collect_by only when set",
          Boolean(shown?.collectBy) &&
            showCollectByDate({
              deliveryMethod: shown?.deliveryMethod,
              readyForCollectionAt: shown?.readyForCollectionAt,
              collectBy: shown?.collectBy,
            }) &&
            hiddenNull?.collectBy == null &&
            hiddenReady?.collectBy == null,
          `set=${shown?.collectBy ?? "null"} null=${hiddenNull?.collectBy ?? "null"} unread=${hiddenReady?.collectBy ?? "null"}`,
        );
      });

      await withCap("h", "other shops cannot extend", async () => {
        const shopB = await createShop("b");
        shops.push(shopB);
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt: new Date().toISOString(),
          collectBy: "2027-01-04T12:00:00.000Z",
        });
        const other = await signInClient(shopB.email);
        const outcome = await extendOrderCollectBy(
          other,
          order.id as string,
          shopB.businessId,
        );
        const { data: after } = await admin
          .from("orders")
          .select("collect_by")
          .eq("id", order.id)
          .single();
        check(
          "h",
          "other shops cannot extend",
          outcome.action === "not_found" &&
            String(after?.collect_by ?? "").startsWith("2027-01-04"),
          `action=${outcome.action} collect_by=${after?.collect_by ?? "null"}`,
        );
      });
    }
  } finally {
    for (const shop of shops) {
      await deleteShop(shop);
    }
    const { data: leftover } = await admin
      .from("businesses")
      .select("id, slug")
      .like("slug", `zz-test-colwin-${tag}%`);
    const { data: pilot } = await admin
      .from("businesses")
      .select("id, slug")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    console.log(
      `cleanup leftover=${(leftover ?? []).map((row) => row.slug).join(",") || "none"} pilot=${pilot?.slug ?? "MISSING"}`,
    );
    if ((leftover ?? []).length) fail("cleanup", "leftover throwaway shop");
    if (pilot?.slug !== PILOT_SLUG) fail("cleanup", "pilot shop missing");
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    const p = results.filter((r) => r.caseId === caseId && r.ok).length;
    const f = results.filter((r) => r.caseId === caseId && !r.ok).length;
    const s = skipped.filter((r) => r.caseId === caseId).length;
    console.log(`CASE ${caseId}: passed=${p} failed=${f} skipped=${s}`);
  }
  console.log(
    `TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
