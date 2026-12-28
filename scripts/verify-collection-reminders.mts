/**
 * Step 54c — collection reminders, overdue seller prompt, cancel-and-refund.
 * Throwaway ZZ-TEST-COLREM-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe stubbed. Fake +4477009xxxxx only.
 * DB cases skip until 20261228230000_collection_reminders.sql is applied.
 *
 *   npx --yes tsx scripts/verify-collection-reminders.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { getTemplateDefinition } from "../src/lib/channels/templates/registry.ts";
import { runCollectionReminders } from "../src/lib/cron/collection-reminders.ts";
import { cancelUncollectedOrder } from "../src/lib/orders/cancel-uncollected-order.ts";
import {
  collectionCancelBuyerText,
  collectionOverdueSellerText,
  collectionReminderText,
  isCollectionOverdueDue,
  isCollectionReminderDue,
} from "../src/lib/orders/collection-reminders.ts";
import { isMissingColumnError } from "../src/lib/orders/delivery-options.ts";
import { extendOrderCollectBy } from "../src/lib/orders/ready-for-collection.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const SUITE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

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
const NAME = `ZZ-TEST-COLREM-${tag}`;
const suiteStarted = Date.now();

type Shop = {
  userId: string;
  email: string;
  businessId: string;
  slug: string;
  sellerPhone: string;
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

let fakePhoneSeq = 870;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

async function columnExists(column: string): Promise<boolean> {
  const { error } = await admin.from("orders").select(column).limit(1);
  if (!error) return true;
  if (isMissingColumnError(error.message, column)) return false;
  throw error;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-colrem-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-colrem-${tag}-${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzColrem-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const sellerPhone = fakePhone();
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: false,
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  await admin.from("customers").insert({
    business_id: business.id,
    phone_e164: sellerPhone,
    name: `ZZ-TEST-COLREM seller ${tag}`,
    preferred_language: "en",
    last_customer_message_at: new Date().toISOString(),
  });
  return {
    userId,
    email,
    businessId: business.id as string,
    slug: business.slug as string,
    sellerPhone,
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
    await admin.from("order_refunds").delete().in("order_id", orderIds);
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

async function createCustomer(
  businessId: string,
  lang: "en" | "fr",
  lastMessageAt: string | null,
) {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: `ZZ-TEST-COLREM ${tag}`,
      preferred_language: lang,
      last_customer_message_at: lastMessageAt,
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
      name: "Reminder Tea",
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
      stock_quantity: 4,
      reserved_quantity: 0,
      track_inventory: true,
    })
    .select("id, stock_quantity")
    .single();
  if (vErr) throw vErr;
  return {
    variantId: variant.id as string,
    stock: Number(variant.stock_quantity) || 0,
  };
}

async function createOrder(params: {
  shop: Shop;
  customerId: string;
  variantId: string;
  status: string;
  deliveryMethod: "collect" | "delivery";
  readyAt?: string | null;
  collectBy?: string | null;
  reminderSentAt?: string | null;
  overdueNotifiedAt?: string | null;
}) {
  const insert: Record<string, unknown> = {
    business_id: params.shop.businessId,
    customer_id: params.customerId,
    thread_id: randomUUID(),
    channel: "whatsapp",
    status: params.status,
    total_pence: 500,
    order_ref: `TF-CR${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
    delivery_method: params.deliveryMethod,
    delivery_fee_pence: params.deliveryMethod === "delivery" ? 350 : 0,
  };
  if (params.readyAt) insert.ready_for_collection_at = params.readyAt;
  if (params.collectBy) insert.collect_by = params.collectBy;
  if (params.reminderSentAt) insert.collect_reminder_sent_at = params.reminderSentAt;
  if (params.overdueNotifiedAt) {
    insert.collect_overdue_notified_at = params.overdueNotifiedAt;
  }
  const { data: order, error } = await admin
    .from("orders")
    .insert(insert)
    .select("id, order_ref, status, delivery_method, total_pence")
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
  return (data ?? [])
    .map((row) => String(row.normalised_text ?? ""))
    .filter((text) => text.includes(orderRef));
}

async function sellerOutbound(shop: Shop, orderRef: string) {
  const { data: customer } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  if (!customer?.id) return [];
  return lastOutbound(customer.id as string, orderRef);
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

async function readOrder(orderId: string) {
  const full = await admin
    .from("orders")
    .select(
      "status, collect_by, collect_reminder_sent_at, collect_overdue_notified_at, restocked_at, refunded_amount_pence",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!full.error) return full.data;
  const basic = await admin
    .from("orders")
    .select("status, collect_by, restocked_at, refunded_amount_pence")
    .eq("id", orderId)
    .single();
  return basic.data;
}

async function main() {
  const shops: Shop[] = [];
  try {
    await withCap("a", "reminder window helpers", () => {
      const now = new Date("2026-12-28T12:00:00.000Z");
      const base = {
        status: "PAID",
        delivery_method: "collect",
        deleted_at: null,
        ready_for_collection_at: "2026-12-27T12:00:00.000Z",
        collect_reminder_sent_at: null,
        collect_overdue_notified_at: null,
      };
      check(
        "a",
        "due inside 2 days",
        isCollectionReminderDue(
          { ...base, collect_by: "2026-12-29T12:00:00.000Z" },
          now,
        ),
      );
      check(
        "a",
        "not due outside 2 days or after collect_by",
        !isCollectionReminderDue(
          { ...base, collect_by: "2026-12-31T13:00:00.000Z" },
          now,
        ) &&
          !isCollectionReminderDue(
            { ...base, collect_by: "2026-12-28T11:00:00.000Z" },
            now,
          ),
      );
      check(
        "a",
        "NULL collect_by ignored",
        !isCollectionReminderDue({ ...base, collect_by: null }, now) &&
          !isCollectionOverdueDue({ ...base, collect_by: null }, now),
      );
    });

    await withCap("b", "copy and templates", () => {
      const collectBy = "2026-01-03T12:00:00.000Z";
      check(
        "b",
        "buyer reminder EN",
        collectionReminderText({
          lang: "en",
          orderRef: "TF-ABC123",
          collectBy,
        }) ===
          "Reminder: your order TF-ABC123 is ready to collect until Saturday 3 January. Reply here to arrange a time.",
      );
      check(
        "b",
        "seller overdue EN",
        collectionOverdueSellerText({
          lang: "en",
          orderRef: "TF-ABC123",
          collectBy,
          url: "https://jelillow.com/dashboard/orders/abc",
        }).includes("was not collected by Saturday 3 January"),
      );
      const reminder = getTemplateDefinition("order_collection_reminder");
      const overdue = getTemplateDefinition("seller_collection_overdue");
      check(
        "b",
        "templates EN+FR and at most 3 variables",
        reminder?.bodies.en ===
          "Reminder: your order {{1}} is ready to collect until {{2}}. Reply here to arrange a time. Thank you." &&
          reminder?.bodies.fr ===
            "Rappel : votre commande {{1}} est prête à retirer jusqu'au {{2}}. Répondez ici pour convenir d'un horaire. Merci." &&
          (reminder?.variables.length ?? 0) <= 3 &&
          overdue?.bodies.en ===
            "Order {{1}} was not collected by {{2}}. Open it in your Jelillow dashboard to extend, cancel or refund: {{3}} Thank you." &&
          overdue?.bodies.fr ===
            "La commande {{1}} n'a pas été retirée avant le {{2}}. Ouvrez-la dans votre tableau de bord Jelillow pour prolonger, annuler ou rembourser : {{3}} Merci." &&
          (overdue?.variables.length ?? 0) <= 3,
      );
      check(
        "b",
        "cancel buyer FR and EN",
        collectionCancelBuyerText({ lang: "en", orderRef: "TF-ABC123" }) ===
          "Your order TF-ABC123 was not collected in time, so it has been cancelled and refunded in full." &&
          collectionCancelBuyerText({ lang: "fr", orderRef: "TF-ABC123" }) ===
            "Votre commande TF-ABC123 n'a pas été retirée à temps, elle a donc été annulée et remboursée en totalité.",
      );
    });

    const hasCollectBy = await columnExists("collect_by");
    const hasReminderCols =
      (await columnExists("collect_reminder_sent_at")) &&
      (await columnExists("collect_overdue_notified_at"));
    const skipReminders =
      "migration 20261228230000_collection_reminders not applied";
    const skipCollectBy = "migration 20261228220000_collect_by not applied";
    if (!hasCollectBy) {
      skip("c", "reminder sent once inside window", skipCollectBy);
      skip("d", "not sent twice", skipCollectBy);
      skip("e", "skipped when template unapproved and window closed", skipCollectBy);
      skip("f", "seller prompt once after collect_by", skipCollectBy);
      skip("g", "extend resets flags and cycle can repeat", skipCollectBy);
      skip("h", "ignored orders", skipCollectBy);
      skip("i", "cancel-and-refund EN and FR", skipCollectBy);
      skip("j", "another shop cannot cancel", skipCollectBy);
    } else {
      const shop = await createShop("a");
      shops.push(shop);
      const product = await createProduct(shop.businessId);
      const now = new Date();
      const inWindowCollectBy = new Date(now.getTime() + DAY_MS).toISOString();
      const farCollectBy = new Date(now.getTime() + 4 * DAY_MS).toISOString();
      const pastCollectBy = new Date(now.getTime() - DAY_MS).toISOString();
      const readyAt = new Date(now.getTime() - 6 * DAY_MS).toISOString();
      const openWindow = now.toISOString();
      const closedWindow = new Date(now.getTime() - 2 * DAY_MS).toISOString();

      if (!hasReminderCols) {
        skip("c", "reminder sent once inside window", skipReminders);
        skip("d", "not sent twice", skipReminders);
        skip("e", "skipped when template unapproved and window closed", skipReminders);
        skip("f", "seller prompt once after collect_by", skipReminders);
        skip("g", "extend resets flags and cycle can repeat", skipReminders);
        skip("h", "ignored orders", skipReminders);
      } else {

      await withCap("c", "reminder sent once inside window", async () => {
        const buyerId = await createCustomer(shop.businessId, "en", openWindow);
        const due = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: inWindowCollectBy,
        });
        const outsideBuyer = await createCustomer(
          shop.businessId,
          "en",
          openWindow,
        );
        const outside = await createOrder({
          shop,
          customerId: outsideBuyer,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: farCollectBy,
        });
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const dueAfter = await readOrder(due.id as string);
        const outsideAfter = await readOrder(outside.id as string);
        const dueMsgs = await lastOutbound(buyerId, due.order_ref as string);
        check(
          "c",
          "reminder sent once inside window and not outside it",
          Boolean(dueAfter?.collect_reminder_sent_at) &&
            dueMsgs.some((text) => text.includes("Reminder: your order")) &&
            !outsideAfter?.collect_reminder_sent_at,
          `due=${dueAfter?.collect_reminder_sent_at ?? "null"} outside=${outsideAfter?.collect_reminder_sent_at ?? "null"}`,
        );
      });

      await withCap("d", "not sent twice", async () => {
        const buyerId = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: inWindowCollectBy,
        });
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const first = (await lastOutbound(buyerId, order.order_ref as string))
          .length;
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const second = (await lastOutbound(buyerId, order.order_ref as string))
          .length;
        check("d", "not sent twice", first === 1 && second === 1, `first=${first} second=${second}`);
      });

      await withCap("e", "unapproved template skip", async () => {
        const buyerId = await createCustomer(
          shop.businessId,
          "en",
          closedWindow,
        );
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: inWindowCollectBy,
        });
        const warnings: string[] = [];
        const original = console.warn;
        console.warn = (...args: unknown[]) => {
          warnings.push(args.map(String).join(" "));
          original(...args);
        };
        try {
          await runCollectionReminders(admin, {
            now,
            businessIds: [shop.businessId],
          });
        } finally {
          console.warn = original;
        }
        const after = await readOrder(order.id as string);
        const msgs = await lastOutbound(buyerId, order.order_ref as string);
        check(
          "e",
          "skipped with warning when template not approved and window closed",
          !after?.collect_reminder_sent_at &&
            msgs.length === 0 &&
            warnings.some((line) =>
              line.includes("order_collection_reminder is not approved"),
            ),
          warnings.join(" | "),
        );
      });

      await withCap("f", "seller prompt once after collect_by", async () => {
        const buyerId = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: pastCollectBy,
        });
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const after = await readOrder(order.id as string);
        const sellerMsgs = await sellerOutbound(shop, order.order_ref as string);
        const buyerMsgs = await lastOutbound(buyerId, order.order_ref as string);
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const sellerAgain = await sellerOutbound(
          shop,
          order.order_ref as string,
        );
        check(
          "f",
          "seller prompt once after collect_by, buyer not messaged",
          Boolean(after?.collect_overdue_notified_at) &&
            sellerMsgs.some((text) => text.includes("was not collected by")) &&
            buyerMsgs.length === 0 &&
            sellerAgain.length === sellerMsgs.length,
          `seller=${sellerMsgs.length} buyer=${buyerMsgs.length}`,
        );
      });

      await withCap("g", "extend resets flags", async () => {
        const buyerId = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: inWindowCollectBy,
          reminderSentAt: now.toISOString(),
          overdueNotifiedAt: now.toISOString(),
        });
        const extended = await extendOrderCollectBy(
          admin,
          order.id as string,
          shop.businessId,
        );
        const afterExtend = await readOrder(order.id as string);
        await admin
          .from("orders")
          .update({ collect_by: inWindowCollectBy })
          .eq("id", order.id);
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const afterRemind = await readOrder(order.id as string);
        check(
          "g",
          "extend resets both flags and the cycle can repeat",
          extended.action === "extended" &&
            afterExtend?.collect_reminder_sent_at == null &&
            afterExtend?.collect_overdue_notified_at == null &&
            Boolean(afterRemind?.collect_reminder_sent_at),
          JSON.stringify({ extended: extended.action, afterExtend, afterRemind }),
        );
      });

      await withCap("h", "ignored orders", async () => {
        const buyerId = await createCustomer(shop.businessId, "en", openWindow);
        const nullBy = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        const collected = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "DELIVERED",
          deliveryMethod: "collect",
          readyAt,
          collectBy: inWindowCollectBy,
        });
        const cancelled = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "CANCELLED",
          deliveryMethod: "collect",
          readyAt,
          collectBy: inWindowCollectBy,
        });
        const delivery = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "delivery",
          collectBy: inWindowCollectBy,
        });
        await runCollectionReminders(admin, {
          now,
          businessIds: [shop.businessId],
        });
        const rows = await Promise.all(
          [nullBy, collected, cancelled, delivery].map((order) =>
            readOrder(order.id as string),
          ),
        );
        check(
          "h",
          "NULL collect_by, collected, cancelled or delivery ignored",
          rows.every(
            (row) =>
              row?.collect_reminder_sent_at == null &&
              row?.collect_overdue_notified_at == null,
          ),
        );
      });
      }

      await withCap("i", "cancel-and-refund EN and FR", async () => {
        const stockBefore = (
          await admin
            .from("product_variants")
            .select("stock_quantity")
            .eq("id", product.variantId)
            .single()
        ).data?.stock_quantity as number;
        const enBuyer = await createCustomer(shop.businessId, "en", openWindow);
        const frBuyer = await createCustomer(shop.businessId, "fr", openWindow);
        const enOrder = await createOrder({
          shop,
          customerId: enBuyer,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: pastCollectBy,
        });
        const frOrder = await createOrder({
          shop,
          customerId: frBuyer,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: pastCollectBy,
        });
        const stub = async (
          _supabase: SupabaseClient,
          orderId: string,
          options?: { amountPence?: number },
        ) => ({
          action: "refund_pending" as const,
          orderId,
          orderRef: "TF-STUB",
          stripeRefundId: `re_stub_${orderId.slice(0, 8)}`,
          amountPence: options?.amountPence ?? 500,
          priorStatus: "PAID",
        });
        const enOut = await cancelUncollectedOrder(
          admin,
          enOrder.id as string,
          shop.businessId,
          { initiateRefund: stub, now },
        );
        const frOut = await cancelUncollectedOrder(
          admin,
          frOrder.id as string,
          shop.businessId,
          { initiateRefund: stub, now },
        );
        const enAfter = await readOrder(enOrder.id as string);
        const frAfter = await readOrder(frOrder.id as string);
        const stockAfter = (
          await admin
            .from("product_variants")
            .select("stock_quantity")
            .eq("id", product.variantId)
            .single()
        ).data?.stock_quantity as number;
        const enMsgs = await lastOutbound(enBuyer, enOrder.order_ref as string);
        const frMsgs = await lastOutbound(frBuyer, frOrder.order_ref as string);
        check(
          "i",
          "cancel-and-refund restocks, cancels, tells buyer EN and FR",
          enOut.ok &&
            frOut.ok &&
            enAfter?.status === "CANCELLED" &&
            frAfter?.status === "CANCELLED" &&
            Boolean(enAfter?.restocked_at) &&
            stockAfter === stockBefore + 2 &&
            enMsgs.some((text) =>
              text.includes("cancelled and refunded in full"),
            ) &&
            frMsgs.some((text) =>
              text.includes("annulée et remboursée en totalité"),
            ),
          `en=${enAfter?.status} fr=${frAfter?.status} stock=${stockBefore}->${stockAfter}`,
        );
      });

      await withCap("j", "another shop cannot cancel", async () => {
        const shopB = await createShop("b");
        shops.push(shopB);
        const buyerId = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyerId,
          variantId: product.variantId,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
          collectBy: pastCollectBy,
        });
        const other = await signInClient(shopB.email);
        const outcome = await cancelUncollectedOrder(
          other,
          order.id as string,
          shopB.businessId,
        );
        const after = await readOrder(order.id as string);
        check(
          "j",
          "another shop's seller cannot cancel",
          !outcome.ok &&
            outcome.reason === "not_found" &&
            after?.status === "PAID",
          `reason=${outcome.ok ? "ok" : outcome.reason} status=${after?.status}`,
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
      .like("slug", `zz-test-colrem-${tag}%`);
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
  for (const caseId of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]) {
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
