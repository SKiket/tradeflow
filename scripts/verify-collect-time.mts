/**
 * Step 54d — buyer collection time proposal and seller confirm.
 * Throwaway ZZ-TEST-COLTIME-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only.
 * DB cases skip until 20261228240000_collect_proposal.sql is applied.
 *
 *   npx --yes tsx scripts/verify-collect-time.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
process.env.TEMPLATES_ENABLED = "true";

const { tryHandleCollectTimeProposal } = await import(
  "../src/lib/orders/collect-time-inbound.ts"
);
const { looksLikeCollectionTime } = await import(
  "../src/lib/orders/collect-time.ts"
);
const { confirmCollectTime } = await import(
  "../src/lib/orders/confirm-collect-time.ts"
);
const { isMissingColumnError } = await import(
  "../src/lib/orders/delivery-options.ts"
);
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-COLTIME-${tag}`;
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
  const slug = `zz-test-coltime-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-coltime-${tag}-${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzColtime-${tag}!aA1`,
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
    name: `ZZ-TEST-COLTIME seller ${tag}`,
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
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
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
  const phone = fakePhone();
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      name: `ZZ-TEST-COLTIME ${tag}`,
      preferred_language: lang,
      last_customer_message_at: lastMessageAt,
    })
    .select("id, phone_e164")
    .single();
  if (error) throw error;
  return { id: data.id as string, phone: data.phone_e164 as string };
}

async function createOrder(params: {
  shop: Shop;
  customerId: string;
  status: string;
  deliveryMethod: "collect" | "delivery";
  readyAt?: string | null;
}) {
  const threadId = randomUUID();
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: params.shop.businessId,
      customer_id: params.customerId,
      thread_id: threadId,
      channel: "whatsapp",
      status: params.status,
      total_pence: 500,
      order_ref: `TF-CT${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      delivery_method: params.deliveryMethod,
      delivery_fee_pence: params.deliveryMethod === "delivery" ? 350 : 0,
      ...(params.readyAt ? { ready_for_collection_at: params.readyAt } : {}),
    })
    .select("id, order_ref, thread_id")
    .single();
  if (error) throw error;
  return {
    id: order.id as string,
    orderRef: order.order_ref as string,
    threadId: order.thread_id as string,
  };
}

async function readProposal(orderId: string) {
  const { data } = await admin
    .from("orders")
    .select(
      "status, collect_proposed_text, collect_proposed_at, collect_confirmed_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  return data;
}

async function outbound(customerId: string) {
  const { data } = await admin
    .from("messages")
    .select("normalised_text, send_mode, template_key")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(20);
  return data ?? [];
}

async function sellerCustomerId(shop: Shop) {
  const { data } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.businessId)
    .eq("phone_e164", shop.sellerPhone)
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

async function propose(params: {
  shop: Shop;
  customerId: string;
  phone: string;
  threadId: string;
  text: string;
}) {
  return tryHandleCollectTimeProposal({
    businessId: params.shop.businessId,
    customerId: params.customerId,
    customerPhoneE164: params.phone,
    threadId: params.threadId,
    messageText: params.text,
    supabase: admin,
  });
}

async function main() {
  const shops: Shop[] = [];
  try {
    await withCap("a", "looksLikeCollectionTime", async () => {
      const positives = [
        "Saturday 11am",
        "tomorrow at 2:30pm",
        "today",
        "14h",
        "14h30",
        "samedi à 14h",
        "demain matin",
        "lundi après-midi",
        "Can I come Friday?",
      ];
      const negatives = [
        "where are you?",
        "où êtes-vous ?",
        "ok thanks",
        "merci",
        "hello",
      ];
      check(
        "a",
        "EN and FR time proposals match",
        positives.every((text) => looksLikeCollectionTime(text)),
        positives.filter((text) => !looksLikeCollectionTime(text)).join(" | "),
      );
      check(
        "a",
        "questions and thanks do not match",
        negatives.every((text) => !looksLikeCollectionTime(text)),
        negatives.filter((text) => looksLikeCollectionTime(text)).join(" | "),
      );
    });

    const ready =
      (await columnExists("collect_proposed_text")) &&
      (await columnExists("collect_proposed_at")) &&
      (await columnExists("collect_confirmed_at"));
    const skipReason = "migration 20261228240000_collect_proposal not applied";
    if (!ready) {
      skip("b", "interceptor stores text and replies once", skipReason);
      skip("c", "falls through without ready collect order or time", skipReason);
      skip("d", "latest proposal replaces earlier and clears confirmation", skipReason);
      skip("e", "seller alert uses fallback template when window closed", skipReason);
      skip("f", "confirm sets flag and messages buyer", skipReason);
      skip("g", "another shop cannot confirm", skipReason);
      skip("h", "collected cancelled delivery ignored", skipReason);
    } else {
      const shop = await createShop("a");
      shops.push(shop);
      const readyAt = new Date().toISOString();
      const openWindow = new Date().toISOString();

      await withCap("b", "interceptor stores and replies once", async () => {
        const buyer = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        const first = await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: order.threadId,
          text: "  Saturday 11am  ",
        });
        const row = await readProposal(order.id);
        const acks = (await outbound(buyer.id)).filter((msg) =>
          String(msg.normalised_text ?? "").includes(
            "passed your proposed time",
          ),
        );
        check(
          "b",
          "interceptor stores the text and replies once",
          first.handled &&
            row?.collect_proposed_text === "Saturday 11am" &&
            Boolean(row?.collect_proposed_at) &&
            row?.collect_confirmed_at == null &&
            acks.length === 1,
          `text=${row?.collect_proposed_text ?? "null"} acks=${acks.length}`,
        );
      });

      await withCap("c", "fall through", async () => {
        const buyer = await createCustomer(shop.businessId, "en", openWindow);
        const notReady = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "collect",
        });
        const noOrder = await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: notReady.threadId,
          text: "Saturday 11am",
        });
        const readyBuyer = await createCustomer(
          shop.businessId,
          "fr",
          openWindow,
        );
        const readyOrder = await createOrder({
          shop,
          customerId: readyBuyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        const question = await propose({
          shop,
          customerId: readyBuyer.id,
          phone: readyBuyer.phone,
          threadId: readyOrder.threadId,
          text: "où êtes-vous ?",
        });
        const row = await readProposal(readyOrder.id);
        check(
          "c",
          "falls through when there is no ready collect order or no time",
          !noOrder.handled &&
            !question.handled &&
            row?.collect_proposed_text == null,
        );
      });

      await withCap("d", "latest proposal wins", async () => {
        const buyer = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: order.threadId,
          text: "Friday 3pm",
        });
        const confirmed = await confirmCollectTime(
          admin,
          order.id,
          shop.businessId,
        );
        await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: order.threadId,
          text: "Saturday 11am",
        });
        const row = await readProposal(order.id);
        check(
          "d",
          "latest proposal replaces the earlier one and clears confirmation",
          confirmed.ok &&
            row?.collect_proposed_text === "Saturday 11am" &&
            row?.collect_confirmed_at == null,
          JSON.stringify(row),
        );
      });

      await withCap("e", "seller fallback template", async () => {
        const closed = new Date(Date.now() - 2 * DAY_MS).toISOString();
        await admin
          .from("customers")
          .update({ last_customer_message_at: closed })
          .eq("business_id", shop.businessId)
          .eq("phone_e164", shop.sellerPhone);
        const buyer = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        const handled = await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: order.threadId,
          text: "tomorrow 11am",
        });
        const sellerId = await sellerCustomerId(shop);
        const msgs = sellerId ? await outbound(sellerId) : [];
        const usedFallback = msgs.some(
          (msg) =>
            msg.template_key === "seller_needs_attention" &&
            (msg.send_mode === "template" || msg.send_mode == null),
        );
        check(
          "e",
          "seller alert uses the fallback template when the window is closed",
          handled.handled && usedFallback,
          JSON.stringify(msgs.slice(0, 3)),
        );
        await admin
          .from("customers")
          .update({ last_customer_message_at: openWindow })
          .eq("business_id", shop.businessId)
          .eq("phone_e164", shop.sellerPhone);
      });

      await withCap("f", "confirm messages buyer", async () => {
        const buyer = await createCustomer(shop.businessId, "fr", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: order.threadId,
          text: "samedi à 14h",
        });
        const outcome = await confirmCollectTime(
          admin,
          order.id,
          shop.businessId,
        );
        const row = await readProposal(order.id);
        const msgs = await outbound(buyer.id);
        check(
          "f",
          "confirm route sets the flag and messages the buyer",
          outcome.ok &&
            Boolean(row?.collect_confirmed_at) &&
            msgs.some((msg) =>
              String(msg.normalised_text ?? "").includes(
                "Confirmé : retrait de la commande",
              ),
            ),
          `confirmed=${row?.collect_confirmed_at ?? "null"}`,
        );
      });

      await withCap("g", "another shop cannot confirm", async () => {
        const shopB = await createShop("b");
        shops.push(shopB);
        const buyer = await createCustomer(shop.businessId, "en", openWindow);
        const order = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        await propose({
          shop,
          customerId: buyer.id,
          phone: buyer.phone,
          threadId: order.threadId,
          text: "Monday 10am",
        });
        const outcome = await confirmCollectTime(
          admin,
          order.id,
          shopB.businessId,
        );
        const row = await readProposal(order.id);
        check(
          "g",
          "another shop's seller cannot confirm",
          !outcome.ok &&
            outcome.reason === "not_found" &&
            row?.collect_confirmed_at == null,
          `reason=${outcome.ok ? "ok" : outcome.reason}`,
        );
      });

      await withCap("h", "ignored orders", async () => {
        const buyer = await createCustomer(shop.businessId, "en", openWindow);
        const collected = await createOrder({
          shop,
          customerId: buyer.id,
          status: "DELIVERED",
          deliveryMethod: "collect",
          readyAt,
        });
        const cancelled = await createOrder({
          shop,
          customerId: buyer.id,
          status: "CANCELLED",
          deliveryMethod: "collect",
          readyAt,
        });
        const delivery = await createOrder({
          shop,
          customerId: buyer.id,
          status: "PAID",
          deliveryMethod: "delivery",
        });
        const resultsIgnored = [];
        for (const order of [collected, cancelled, delivery]) {
          resultsIgnored.push(
            await propose({
              shop,
              customerId: buyer.id,
              phone: buyer.phone,
              threadId: order.threadId,
              text: "Saturday 11am",
            }),
          );
        }
        const rows = await Promise.all(
          [collected, cancelled, delivery].map((order) =>
            readProposal(order.id),
          ),
        );
        check(
          "h",
          "collected, cancelled or delivery orders ignored",
          resultsIgnored.every((row) => !row.handled) &&
            rows.every((row) => row?.collect_proposed_text == null),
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
      .like("slug", `zz-test-coltime-${tag}%`);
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
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
