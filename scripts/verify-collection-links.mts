/**
 * Step 55c — collection messages carry the tokenised tracking link.
 * Throwaway ZZ-TEST-COLLINK-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only.
 * Template test rows are scoped to the throwaway shop; platform rows are read only.
 *
 *   npx --yes tsx scripts/verify-collection-links.mts
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { SupabaseClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const HOUR = 60 * 60 * 1000;

for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
  const tline = line.trim();
  if (!tline || tline.startsWith("#")) continue;
  const eq = tline.indexOf("=");
  if (eq === -1) continue;
  let v = tline.slice(eq + 1);
  if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
  process.env[tline.slice(0, eq)] ??= v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";

const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { trackingUrl } = await import("../src/lib/storefront/url.ts");
const { t } = await import("../src/lib/i18n/index.ts");
const { getTemplateDefinition, toContentVariables } = await import(
  "../src/lib/channels/templates/registry.ts"
);
const { markReadyForCollection, collectOrder } = await import("../src/lib/orders/dispatch-order.ts");
const { fulfilPaidOrder } = await import("../src/lib/orders/fulfil-order.ts");
const { runCollectionReminders } = await import("../src/lib/cron/collection-reminders.ts");
const { tryHandleCollectTimeProposal } = await import("../src/lib/orders/collect-time-inbound.ts");
const { confirmCollectTime } = await import("../src/lib/orders/confirm-collect-time.ts");
const { cancelUncollectedOrder } = await import("../src/lib/orders/cancel-uncollected-order.ts");
const { collectionCancelBuyerText } = await import("../src/lib/orders/collection-reminders.ts");
const { formatCollectBy } = await import("../src/lib/orders/collect-window.ts");
const { readyForCollectionTemplate, collectionReminderTemplate } = await import(
  "../src/lib/orders/collection-templates.ts"
);

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-COLLINK-${tag}`;
const LINK_KEYS = ["order_ready_for_collection_link", "order_collection_reminder_link"] as const;
const SAMPLE_URL = "https://jelillow.com/t/TF-ABC123?k=0123456789abcdef0123456789abcdef";

const results: boolean[] = [];
let skipped = 0;

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const detail = await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
    results.push(true);
    console.log(`PASS  ${name}${typeof detail === "string" ? ` — ${detail}` : ""}`);
  } catch (err) {
    results.push(false);
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : String(err)}`);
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

let phoneSeq = 400;
const fakePhone = () => `+447700900${String(++phoneSeq % 1000).padStart(3, "0")}`;

type Shop = { userId: string; businessId: string; slug: string };
type Lang = "en" | "fr";
type Order = { id: string; ref: string; token: string; customerId: string; phone: string; threadId: string };
const allTokens = new Set<string>();

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-collink-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG) throw new Error("refusing pilot");
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email: `zz-collink-${tag}-${suffix}@example.com`,
    password: `ZzCollink-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const sellerPhone = fakePhone();
  const { data: business, error } = await admin
    .from("businesses")
    .insert({
      owner_user_id: created.user.id,
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: false,
      whatsapp_phone_e164: fakePhone(),
      seller_whatsapp_phone_e164: sellerPhone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      collect_flexible: true,
    })
    .select("id, slug")
    .single();
  if (error) {
    await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
    throw error;
  }
  await admin.from("customers").insert({
    business_id: business.id,
    phone_e164: sellerPhone,
    name: `${NAME} seller`,
    preferred_language: "en",
    last_customer_message_at: new Date().toISOString(),
  });
  return { userId: created.user.id, businessId: business.id as string, slug };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  await admin.from("message_templates").delete().eq("business_id", shop.businessId);
  const { data: orders } = await admin.from("orders").select("id").eq("business_id", shop.businessId);
  const ids = (orders ?? []).map((o) => o.id as string);
  if (ids.length) {
    await admin.from("order_status_history").delete().in("order_id", ids);
    await admin.from("order_items").delete().in("order_id", ids);
    await admin.from("orders").delete().in("id", ids);
  }
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createOrder(
  shop: Shop,
  lang: Lang,
  opts: { closed?: boolean; status?: string; ready?: boolean } = {},
): Promise<Order> {
  const phone = fakePhone();
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({
      business_id: shop.businessId,
      phone_e164: phone,
      name: `${NAME} buyer`,
      preferred_language: lang,
      last_customer_message_at: new Date(Date.now() - (opts.closed ? 30 * HOUR : 0)).toISOString(),
    })
    .select("id")
    .single();
  if (cErr) throw cErr;
  const threadId = randomUUID();
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: shop.businessId,
      customer_id: customer.id,
      thread_id: threadId,
      channel: "whatsapp",
      status: opts.status ?? "PAID",
      total_pence: 500,
      delivery_fee_pence: 0,
      delivery_method: "collect",
      order_ref: `TF-CL${randomBytes(4).toString("hex").toUpperCase()}`,
      ...(opts.ready
        ? {
            ready_for_collection_at: new Date().toISOString(),
            collect_by: new Date(Date.now() + 6 * 24 * HOUR).toISOString(),
          }
        : {}),
    })
    .select("id, order_ref, tracking_token")
    .single();
  if (error) throw error;
  allTokens.add(order.tracking_token as string);
  return {
    id: order.id as string,
    ref: order.order_ref as string,
    token: order.tracking_token as string,
    customerId: customer.id as string,
    phone,
    threadId,
  };
}

async function latest(order: Order) {
  const { data } = await admin
    .from("messages")
    .select("normalised_text, raw_payload, send_mode, template_key")
    .eq("customer_id", order.customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  assert(data, `no outbound message for ${order.ref}`);
  const payload = (data.raw_payload ?? {}) as {
    content_sid?: string;
    content_variables?: Record<string, string>;
    template?: { key?: string; variables?: Record<string, string> };
  };
  return {
    text: String(data.normalised_text ?? ""),
    mode: data.send_mode as string | null,
    key: data.template_key as string | null,
    payload,
  };
}

function assertOwnLink(text: string, order: Order, lang: Lang, what: string) {
  const line = t("dispatch.track_order", lang, { url: trackingUrl(order.ref, order.token) });
  assert(text.includes(line), `${what} ${lang}: missing tracking line`);
  for (const other of allTokens) {
    if (other !== order.token) assert(!text.includes(other), `${what}: used another order's token`);
  }
}

async function shopTemplate(shop: Shop, key: string, lang: Lang, status: "approved" | "draft") {
  const def = getTemplateDefinition(key)!;
  const sid = `HXzz${randomBytes(8).toString("hex")}`;
  const { error } = await admin.from("message_templates").insert({
    template_key: key,
    language: lang,
    body: def.bodies[lang],
    variable_names: def.variables.map((v) => v.name),
    category: "utility",
    meta_status: status,
    twilio_content_sid: status === "approved" ? sid : null,
    business_id: shop.businessId,
  });
  if (error) throw error;
  return sid;
}

async function makeReminderDue(order: Order) {
  const collectBy = new Date(Date.now() + 24 * HOUR).toISOString();
  const { error } = await admin.from("orders").update({ collect_by: collectBy }).eq("id", order.id);
  if (error) throw error;
  return collectBy;
}

async function propose(shop: Shop, order: Order, text: string) {
  const res = await tryHandleCollectTimeProposal({
    businessId: shop.businessId,
    customerId: order.customerId,
    customerPhoneE164: order.phone,
    threadId: order.threadId,
    messageText: text,
    supabase: admin,
  });
  assert(res.handled, "proposal not handled");
}

/** Client whose template lookups find nothing, for the unapproved path. */
function noTemplatesClient(): SupabaseClient {
  return {
    from: (table: string) => {
      const q = admin.from(table);
      if (table !== "message_templates") return q;
      const select = q.select.bind(q);
      return Object.assign(q, {
        select: (cols: string) => select(cols).eq("template_key", "__none__"),
      });
    },
  } as unknown as SupabaseClient;
}

async function main() {
  const shops: Shop[] = [];
  try {
    await check("new _link templates have the exact bodies and variables", () => {
      const ready = getTemplateDefinition("order_ready_for_collection_link");
      const reminder = getTemplateDefinition("order_collection_reminder_link");
      assert(ready?.category === "utility" && reminder?.category === "utility", "category");
      assert(ready.variables.map((v) => v.name).join() === "orderRef,url", "ready vars");
      assert(reminder.variables.map((v) => v.name).join() === "orderRef,date,url", "reminder vars");
      assert(ready.variables[1].sample === SAMPLE_URL && reminder.variables[2].sample === SAMPLE_URL, "url sample");
      assert(
        ready.bodies.en === "Good news, your order {{1}} is ready to collect. Address, hours and collect-by date: {{2}} Reply here to arrange a time." &&
          ready.bodies.fr === "Bonne nouvelle, votre commande {{1}} est prête à retirer. Adresse, horaires et date limite : {{2}} Répondez ici pour convenir d'un horaire.",
        "ready bodies",
      );
      assert(
        reminder.bodies.en === "Reminder: your order {{1}} is ready to collect until {{2}}. Details: {{3}} Reply here to arrange a time. Thank you." &&
          reminder.bodies.fr === "Rappel : votre commande {{1}} est prête à retirer jusqu'au {{2}}. Détails : {{3}} Répondez ici pour convenir d'un horaire. Merci.",
        "reminder bodies",
      );
      assert(toContentVariables("order_ready_for_collection_link", { orderRef: "TF-A", url: SAMPLE_URL })["2"] === SAMPLE_URL, "mapping");
      assert(getTemplateDefinition("order_ready_for_collection")?.variables.length === 1, "old ready changed");
      assert(getTemplateDefinition("order_collection_reminder")?.variables.map((v) => v.name).join() === "ref,date", "old reminder changed");
    });

    const shop = await createShop("a");
    shops.push(shop);
    // A second order that must never leak its token into other messages.
    await createOrder(shop, "en");

    for (const lang of ["en", "fr"] as const) {
      await check(`${lang}: free-form collection messages carry the order's link`, async () => {
        const order = await createOrder(shop, lang, { status: "AWAITING_PAYMENT" });
        const paid = await fulfilPaidOrder(admin, order.id);
        assert(paid.action === "fulfilled", `fulfil ${paid.action}`);
        assertOwnLink((await latest(order)).text, order, lang, "payment");

        const ready = await markReadyForCollection(admin, order.id);
        assert(ready.action === "ready", `ready ${ready.action}`);
        assertOwnLink((await latest(order)).text, order, lang, "ready");

        await makeReminderDue(order);
        const run = await runCollectionReminders(admin, { businessIds: [shop.businessId] });
        assert(run.remindersSent === 1, `reminders ${run.remindersSent}`);
        const reminder = await latest(order);
        assert(reminder.text.startsWith(lang === "fr" ? "Rappel" : "Reminder"), "reminder not sent");
        assertOwnLink(reminder.text, order, lang, "reminder");

        await propose(shop, order, lang === "fr" ? "samedi 11h" : "Saturday 11am");
        const ack = await latest(order);
        assert(ack.text.startsWith(t("collect.proposal_ack", lang)), "ack not sent");
        assertOwnLink(ack.text, order, lang, "proposal ack");

        const confirmed = await confirmCollectTime(admin, order.id, shop.businessId);
        assert(confirmed.ok && confirmed.buyerMessaged, "confirm");
        const confirmMsg = await latest(order);
        assert(confirmMsg.text.includes(order.ref) && /Confirm/.test(confirmMsg.text), "confirm text");
        assertOwnLink(confirmMsg.text, order, lang, "confirmed");

        const meet = await createOrder(shop, lang, { ready: true });
        await propose(shop, meet, lang === "fr" ? "chez moi" : "my place");
        assertOwnLink((await latest(meet)).text, meet, lang, "meet ack");
        const met = await confirmCollectTime(admin, meet.id, shop.businessId, {
          text: lang === "fr" ? "samedi 11h chez vous" : "Saturday 11am at your home",
        });
        assert(met.ok && met.buyerMessaged, "meet confirm");
        assertOwnLink((await latest(meet)).text, meet, lang, "meet elsewhere");

        const agreed = await createOrder(shop, lang, { ready: true });
        const initiated = await confirmCollectTime(admin, agreed.id, shop.businessId, {
          text: lang === "fr" ? "dimanche 10h" : "Sunday 10am",
        });
        assert(initiated.ok && initiated.buyerMessaged, "seller-initiated");
        assertOwnLink((await latest(agreed)).text, agreed, lang, "seller-initiated");

        const collected = await collectOrder(admin, order.id);
        assert(collected.action === "collected", `collect ${collected.action}`);
        const thanks = await latest(order);
        assert(thanks.text.startsWith(t("collect.thanks", lang, { orderRef: order.ref })), "thanks");
        assertOwnLink(thanks.text, order, lang, "collected");
      });
    }

    await check("cancelled-order message has no tracking link", async () => {
      for (const lang of ["en", "fr"] as const) {
        const order = await createOrder(shop, lang, { ready: true });
        await admin.from("orders").update({ collect_by: new Date(Date.now() - HOUR).toISOString() }).eq("id", order.id);
        const out = await cancelUncollectedOrder(admin, order.id, shop.businessId, {
          initiateRefund: async (_s, orderId, options) => ({
            action: "refund_pending" as const,
            orderId,
            orderRef: order.ref,
            stripeRefundId: `re_stub_${orderId.slice(0, 8)}`,
            amountPence: options?.amountPence ?? 500,
            priorStatus: "PAID",
          }),
        });
        assert(out.ok, `cancel ${lang}`);
        const msg = await latest(order);
        assert(msg.text === collectionCancelBuyerText({ lang, orderRef: order.ref }), "cancel text");
        assert(!msg.text.includes("?k="), "cancel has link");
      }
    });

    await check("no approved _link template falls back to the existing keys", async () => {
      const none = noTemplatesClient();
      const ready = await readyForCollectionTemplate(none, {
        businessId: shop.businessId, lang: "en", orderRef: "TF-ABC123", url: SAMPLE_URL,
      });
      const reminder = await collectionReminderTemplate(none, {
        businessId: shop.businessId, lang: "fr", orderRef: "TF-ABC123", date: "samedi", url: SAMPLE_URL,
      });
      assert(ready.key === "order_ready_for_collection" && ready.variables.orderRef === "TF-ABC123", "ready fallback");
      assert(reminder.key === "order_collection_reminder" && reminder.variables.ref === "TF-ABC123", "reminder fallback");
    });

    const { data: platformLink } = await admin
      .from("message_templates")
      .select("template_key")
      .in("template_key", [...LINK_KEYS])
      .is("business_id", null)
      .eq("meta_status", "approved");
    const fallbackName = "outside window with _link unapproved uses existing templates";
    if (platformLink?.length) {
      skip(fallbackName, "platform _link templates are already approved");
    } else {
      await check(fallbackName, async () => {
        const fb = await createShop("b");
        shops.push(fb);
        for (const lang of ["en", "fr"] as const) {
          for (const key of LINK_KEYS) await shopTemplate(fb, key, lang, "draft");
          await shopTemplate(fb, "order_ready_for_collection", lang, "approved");
          await shopTemplate(fb, "order_collection_reminder", lang, "approved");
          const order = await createOrder(fb, lang, { closed: true });
          const ready = await markReadyForCollection(admin, order.id);
          assert(ready.action === "ready", `ready ${ready.action}`);
          const msg = await latest(order);
          assert(msg.mode === "template" && msg.key === "order_ready_for_collection", `ready used ${msg.key}`);
          await makeReminderDue(order);
          const run = await runCollectionReminders(admin, { businessIds: [fb.businessId] });
          assert(run.remindersSent === 1, `reminders ${run.remindersSent}`);
          const rem = await latest(order);
          assert(rem.mode === "template" && rem.key === "order_collection_reminder", `reminder used ${rem.key}`);
        }
      });
    }

    await check("outside window with _link approved uses the new templates and URL", async () => {
      const lk = await createShop("c");
      shops.push(lk);
      for (const lang of ["en", "fr"] as const) {
        const readySid = await shopTemplate(lk, "order_ready_for_collection_link", lang, "approved");
        const reminderSid = await shopTemplate(lk, "order_collection_reminder_link", lang, "approved");
        const order = await createOrder(lk, lang, { closed: true });
        const url = trackingUrl(order.ref, order.token);

        const ready = await markReadyForCollection(admin, order.id);
        assert(ready.action === "ready", `ready ${ready.action}`);
        const msg = await latest(order);
        assert(msg.mode === "template" && msg.key === "order_ready_for_collection_link", `ready used ${msg.key}`);
        assert(msg.payload.content_sid === readySid, "ready sid");
        assert(msg.payload.content_variables?.["1"] === order.ref && msg.payload.content_variables?.["2"] === url, "ready vars");

        const collectBy = await makeReminderDue(order);
        const run = await runCollectionReminders(admin, { businessIds: [lk.businessId] });
        assert(run.remindersSent === 1, `reminders ${run.remindersSent}`);
        const rem = await latest(order);
        assert(rem.mode === "template" && rem.key === "order_collection_reminder_link", `reminder used ${rem.key}`);
        assert(rem.payload.content_sid === reminderSid, "reminder sid");
        const vars = rem.payload.content_variables ?? {};
        assert(vars["1"] === order.ref && vars["2"] === formatCollectBy(collectBy, lang) && vars["3"] === url, "reminder vars");
      }
    });

    await check("seeded platform _link rows exist for EN and FR", async () => {
      const { data } = await admin
        .from("message_templates")
        .select("template_key, language, meta_status")
        .in("template_key", [...LINK_KEYS])
        .is("business_id", null);
      assert(data?.length === 4, `found ${data?.length ?? 0}`);
      return data.map((r) => `${r.template_key}/${r.language}=${r.meta_status}`).join(", ");
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    for (const shop of shops) await deleteShop(shop);
    const { data: leftover } = await admin.from("businesses").select("slug").like("slug", `zz-test-collink-${tag}%`);
    const { data: pilot } = await admin.from("businesses").select("slug").eq("slug", PILOT_SLUG).maybeSingle();
    console.log(`cleanup leftover=${(leftover ?? []).map((r) => r.slug).join(",") || "none"} pilot=${pilot?.slug ?? "MISSING"}`);
    if ((leftover ?? []).length || pilot?.slug !== PILOT_SLUG) {
      results.push(false);
      console.error("FAIL  cleanup");
    }
    const passed = results.filter(Boolean).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
    process.exit(failed ? 1 : 0);
  }
}

void main();
