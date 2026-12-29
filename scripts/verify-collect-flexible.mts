/**
 * Step 54e — flexible collection place and time.
 * Throwaway ZZ-TEST-COLFLEX-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only.
 * DB cases skip until 20261229001000_collect_flexible.sql is applied.
 *
 *   npx --yes tsx scripts/verify-collect-flexible.mts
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
const { looksLikeCollectionPlace } = await import(
  "../src/lib/orders/collect-time.ts"
);
const { confirmCollectTime } = await import(
  "../src/lib/orders/confirm-collect-time.ts"
);
const { collectReadyMessage } = await import(
  "../src/lib/orders/collect-details.ts"
);
const { isMissingColumnError } = await import(
  "../src/lib/orders/delivery-options.ts"
);
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-COLFLEX-${tag}`;
const suiteStarted = Date.now();
const NONE = { address: null, hours: null, instructions: null };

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

let fakePhoneSeq = 910;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

async function ordersColumnExists(column: string): Promise<boolean> {
  const { error } = await admin.from("orders").select(column).limit(1);
  if (!error) return true;
  if (isMissingColumnError(error.message, column)) return false;
  throw error;
}

async function businessColumnExists(column: string): Promise<boolean> {
  const { error } = await admin.from("businesses").select(column).limit(1);
  if (!error) return true;
  if (isMissingColumnError(error.message, column)) return false;
  throw error;
}

async function createShop(suffix: string, flexible: boolean): Promise<Shop> {
  const slug = `zz-test-colflex-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-colflex-${tag}-${suffix}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzColflex-${tag}!aA1`,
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
      collect_flexible: flexible,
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
    name: `ZZ-TEST-COLFLEX seller ${tag}`,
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
      name: `ZZ-TEST-COLFLEX ${tag}`,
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
      order_ref: `TF-CF${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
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

async function readOrder(orderId: string) {
  const { data } = await admin
    .from("orders")
    .select(
      "status, collect_proposed_text, collect_proposed_at, collect_confirmed_at, collect_agreed_text",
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
    await withCap("a", "looksLikeCollectionPlace", async () => {
      const positives = [
        "my place",
        "my home this evening",
        "at my house",
        "chez moi",
        "chez nous",
        "near the station",
        "meet at the station",
        "rendez-vous devant la gare",
        "on peut se retrouver",
        "devant chez moi",
        "près de la gare",
        "à la gare",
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
        "EN and FR place proposals match",
        positives.every((text) => looksLikeCollectionPlace(text)),
        positives.filter((text) => !looksLikeCollectionPlace(text)).join(" | "),
      );
      check(
        "a",
        "questions and thanks do not match",
        negatives.every((text) => !looksLikeCollectionPlace(text)),
        negatives.filter((text) => looksLikeCollectionPlace(text)).join(" | "),
      );
    });

    await withCap("f", "ready lines differ by flag", async () => {
      const enOff = collectReadyMessage("en", "TF-ABC123", NONE, null, false);
      const enOn = collectReadyMessage("en", "TF-ABC123", NONE, null, true);
      const frOff = collectReadyMessage("fr", "TF-ABC123", NONE, null, false);
      const frOn = collectReadyMessage("fr", "TF-ABC123", NONE, null, true);
      check(
        "f",
        "message lines differ by flag",
        enOff.includes("Reply with the day and time you plan to come.") &&
          !enOff.includes("or suggest another place") &&
          enOn.includes(
            "Reply with the day and time you plan to come, or suggest another place that suits you.",
          ) &&
          frOff.includes(
            "Répondez avec le jour et l'heure où vous comptez venir.",
          ) &&
          !frOff.includes("ou proposez un autre lieu") &&
          frOn.includes(
            "Répondez avec le jour et l'heure où vous comptez venir, ou proposez un autre lieu qui vous arrange.",
          ),
      );
    });

    const ready =
      (await ordersColumnExists("collect_proposed_text")) &&
      (await ordersColumnExists("collect_agreed_text")) &&
      (await businessColumnExists("collect_flexible"));
    const skipReason = "migration 20261229001000_collect_flexible not applied";
    if (!ready) {
      skip("b", "place-only falls through when not flexible", skipReason);
      skip("c", "flexible place proposal stored and seller alerted", skipReason);
      skip("d", "edited confirmation stored and sent", skipReason);
      skip("e", "seller-initiated agreement and closed window", skipReason);
      skip("g", "another shop cannot confirm", skipReason);
      skip("h", "collected cancelled delivery ignored", skipReason);
    } else {
      const readyAt = new Date().toISOString();
      const openWindow = new Date().toISOString();

      await withCap("b", "not flexible place-only falls through", async () => {
        const shop = await createShop("off", false);
        shops.push(shop);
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
          text: "chez moi",
        });
        const row = await readOrder(order.id);
        check(
          "b",
          "with collect_flexible false a place-only message falls through",
          !handled.handled && row?.collect_proposed_text == null,
          `handled=${handled.handled} text=${row?.collect_proposed_text ?? "null"}`,
        );
      });

      await withCap("c", "flexible place proposal", async () => {
        const shop = await createShop("on", true);
        shops.push(shop);
        const buyer = await createCustomer(shop.businessId, "fr", openWindow);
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
          text: "près de la gare",
        });
        const row = await readOrder(order.id);
        const sellerId = await sellerCustomerId(shop);
        const sellerMsgs = sellerId ? await outbound(sellerId) : [];
        const alerted = sellerMsgs.some((msg) =>
          String(msg.normalised_text ?? "").includes("près de la gare"),
        );
        check(
          "c",
          "with collect_flexible true a place proposal is stored and the seller alerted",
          handled.handled &&
            row?.collect_proposed_text === "près de la gare" &&
            alerted,
          `text=${row?.collect_proposed_text ?? "null"} alerted=${alerted}`,
        );
      });

      await withCap("d", "edited confirmation EN and FR", async () => {
        const shop = await createShop("edit", true);
        shops.push(shop);
        const enBuyer = await createCustomer(shop.businessId, "en", openWindow);
        const enOrder = await createOrder({
          shop,
          customerId: enBuyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        await propose({
          shop,
          customerId: enBuyer.id,
          phone: enBuyer.phone,
          threadId: enOrder.threadId,
          text: "Saturday 11am",
        });
        const edited = "Saturday 11am at your home, 12 Oak Road";
        const enOut = await confirmCollectTime(
          admin,
          enOrder.id,
          shop.businessId,
          { text: edited },
        );
        const enRow = await readOrder(enOrder.id);
        const enMsgs = await outbound(enBuyer.id);
        const enSent = enMsgs.some((msg) =>
          String(msg.normalised_text ?? "").includes(
            `Confirmed: collection of order ${enOrder.orderRef}: ${edited}. See you then!`,
          ),
        );
        check(
          "d",
          "edited EN confirmation is stored and sent",
          enOut.ok &&
            enRow?.collect_agreed_text === edited &&
            Boolean(enRow?.collect_confirmed_at) &&
            enSent,
          `agreed=${enRow?.collect_agreed_text ?? "null"} sent=${enSent}`,
        );

        const frBuyer = await createCustomer(shop.businessId, "fr", openWindow);
        const frOrder = await createOrder({
          shop,
          customerId: frBuyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        await propose({
          shop,
          customerId: frBuyer.id,
          phone: frBuyer.phone,
          threadId: frOrder.threadId,
          text: "samedi à 14h",
        });
        const frEdited = "samedi 14h chez vous, 12 Oak Road";
        const frOut = await confirmCollectTime(
          admin,
          frOrder.id,
          shop.businessId,
          { text: frEdited },
        );
        const frRow = await readOrder(frOrder.id);
        const frMsgs = await outbound(frBuyer.id);
        const frSent = frMsgs.some((msg) =>
          String(msg.normalised_text ?? "").includes(
            `Confirmé : retrait de la commande ${frOrder.orderRef} : ${frEdited}. À bientôt !`,
          ),
        );
        check(
          "d",
          "edited FR confirmation is stored and sent",
          frOut.ok &&
            frRow?.collect_agreed_text === frEdited &&
            frSent,
          `agreed=${frRow?.collect_agreed_text ?? "null"} sent=${frSent}`,
        );
      });

      await withCap("e", "seller-initiated agreement", async () => {
        const shop = await createShop("agree", true);
        shops.push(shop);
        const openBuyer = await createCustomer(
          shop.businessId,
          "en",
          openWindow,
        );
        const openOrder = await createOrder({
          shop,
          customerId: openBuyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        const agreed = "Friday 4pm at the station";
        const openOut = await confirmCollectTime(
          admin,
          openOrder.id,
          shop.businessId,
          { text: agreed },
        );
        const openRow = await readOrder(openOrder.id);
        const openMsgs = await outbound(openBuyer.id);
        const openSent = openMsgs.some((msg) =>
          String(msg.normalised_text ?? "").includes(agreed),
        );
        check(
          "e",
          "seller-initiated agreement stores the text and messages the buyer",
          openOut.ok &&
            openOut.ok &&
            openOut.buyerMessaged &&
            openRow?.collect_agreed_text === agreed &&
            openSent,
          `messaged=${openOut.ok ? openOut.buyerMessaged : false}`,
        );

        const closed = new Date(Date.now() - 2 * DAY_MS).toISOString();
        const closedBuyer = await createCustomer(
          shop.businessId,
          "en",
          closed,
        );
        const closedOrder = await createOrder({
          shop,
          customerId: closedBuyer.id,
          status: "PAID",
          deliveryMethod: "collect",
          readyAt,
        });
        const closedText = "Sunday 10am near the station";
        const closedOut = await confirmCollectTime(
          admin,
          closedOrder.id,
          shop.businessId,
          { text: closedText },
        );
        const closedRow = await readOrder(closedOrder.id);
        const closedMsgs = await outbound(closedBuyer.id);
        const closedSent = closedMsgs.some((msg) =>
          String(msg.normalised_text ?? "").includes(closedText),
        );
        check(
          "e",
          "closed window saves the agreement and does not message the buyer",
          closedOut.ok &&
            closedOut.buyerMessaged === false &&
            closedOut.buyerMissedClosedWindow === true &&
            closedRow?.collect_agreed_text === closedText &&
            !closedSent,
          `messaged=${closedOut.ok ? closedOut.buyerMessaged : "no"} sent=${closedSent}`,
        );
      });

      await withCap("g", "another shop cannot confirm", async () => {
        const shop = await createShop("own", true);
        const shopB = await createShop("other", true);
        shops.push(shop, shopB);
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
          text: "my place",
        });
        const outcome = await confirmCollectTime(
          admin,
          order.id,
          shopB.businessId,
          { text: "my place" },
        );
        const row = await readOrder(order.id);
        check(
          "g",
          "another shop's seller cannot confirm",
          !outcome.ok &&
            outcome.reason === "not_found" &&
            row?.collect_confirmed_at == null &&
            row?.collect_agreed_text == null,
          `reason=${outcome.ok ? "ok" : outcome.reason}`,
        );
      });

      await withCap("h", "ignored orders", async () => {
        const shop = await createShop("ign", true);
        shops.push(shop);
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
        const ignored = [];
        for (const order of [collected, cancelled, delivery]) {
          ignored.push(
            await propose({
              shop,
              customerId: buyer.id,
              phone: buyer.phone,
              threadId: order.threadId,
              text: "my place",
            }),
          );
        }
        const confirms = [];
        for (const order of [collected, cancelled, delivery]) {
          confirms.push(
            await confirmCollectTime(admin, order.id, shop.businessId, {
              text: "Saturday 11am at your home",
            }),
          );
        }
        const rows = await Promise.all(
          [collected, cancelled, delivery].map((order) => readOrder(order.id)),
        );
        check(
          "h",
          "collected, cancelled or delivery orders ignored",
          ignored.every((row) => !row.handled) &&
            confirms.every((row) => !row.ok) &&
            rows.every(
              (row) =>
                row?.collect_proposed_text == null &&
                row?.collect_agreed_text == null,
            ),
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
      .like("slug", `zz-test-colflex-${tag}%`);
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
