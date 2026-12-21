/**
 * Step 37 — monthly message cost report, pure checks plus one throwaway shop.
 * Never touches herbal-tisane-shop. TWILIO_DRY_RUN on. Stripe TEST only.
 *
 *   npx --yes tsx scripts/verify-message-cost-report.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeShopMessageCost,
  countShopMessages,
  emptyShopMessageCounts,
  isInLondonMonth,
  londonMonthBounds,
  type ShopMessageCounts,
} from "../src/lib/costs/message-cost.ts";
import {
  MESSAGING_RATES,
  type MessagingRates,
} from "../src/lib/costs/messaging-rates.ts";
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
const NAME = `ZZ-TEST-MSGCOST-${tag}`;
const started = Date.now();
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
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

const FAKE_RATES: MessagingRates = {
  twilioFeePerMessageGbp: 0.01,
  metaUtilityTemplateRateGbp: 0.02,
  metaServiceRateGbp: 0.03,
  metaFreeServiceMessagesPerNumberPerMonth: 1000,
  numberRentalPerMonthGbp: 1.8895,
};

function counts(partial: Partial<ShopMessageCounts>): ShopMessageCounts {
  return { ...emptyShopMessageCounts(true), ...partial };
}

function fakePhone(): string {
  const n = Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000;
  return `+4477009${String(n).padStart(5, "0")}`;
}

async function main() {
  let exitCode = 0;
  let userId: string | null = null;
  let businessId: string | null = null;

  check(
    "config leaves Twilio and Meta UK rates null",
    MESSAGING_RATES.twilioFeePerMessageGbp === null &&
      MESSAGING_RATES.metaUtilityTemplateRateGbp === null &&
      MESSAGING_RATES.metaServiceRateGbp === null,
  );
  check(
    "free service allowance is 1000",
    MESSAGING_RATES.metaFreeServiceMessagesPerNumberPerMonth === 1000,
  );

  const at1000 = computeShopMessageCost(
    counts({
      inbound: 10,
      outboundFreeformBuyer: 800,
      outboundFreeformSeller: 200,
      deliveredFreeform: 1000,
      nonFailedOutbound: 1000,
    }),
    FAKE_RATES,
  );
  check(
    "1000 freeform messages charge 0 Meta service",
    at1000.metaServiceGbp === 0,
    String(at1000.metaServiceGbp),
  );
  check(
    "1000 freeform Twilio is (10+1000)*0.01",
    at1000.twilioGbp === 10.1,
    String(at1000.twilioGbp),
  );

  const at1001 = computeShopMessageCost(
    counts({
      inbound: 10,
      outboundFreeformBuyer: 801,
      outboundFreeformSeller: 200,
      deliveredFreeform: 1001,
      nonFailedOutbound: 1001,
    }),
    FAKE_RATES,
  );
  check(
    "1001 freeform messages charge 1 Meta service",
    at1001.metaServiceGbp === 0.03,
    String(at1001.metaServiceGbp),
  );

  const withFailed = computeShopMessageCost(
    counts({
      inbound: 2,
      outboundFreeformBuyer: 3,
      deliveredFreeform: 3,
      outboundTemplateBuyer: 1,
      deliveredTemplates: 1,
      templatesByKey: { order_dispatched: { buyer: 1, seller: 0 } },
      failedOutbound: 7,
      nonFailedOutbound: 4,
    }),
    FAKE_RATES,
  );
  // Twilio: (2 inbound + 4 non-failed) * 0.01 = 0.06
  // Meta templates: 1 * 0.02 = 0.02
  // Meta service: max(0, 3-1000) * 0.03 = 0
  // rental 1.8895
  // total 1.9695
  check(
    "failed outbound is not charged by Meta or Twilio",
    withFailed.twilioGbp === 0.06 &&
      withFailed.metaTemplatesGbp === 0.02 &&
      withFailed.metaServiceGbp === 0 &&
      withFailed.totalGbp === 1.9695,
    JSON.stringify({
      twilio: withFailed.twilioGbp,
      templates: withFailed.metaTemplatesGbp,
      service: withFailed.metaServiceGbp,
      total: withFailed.totalGbp,
    }),
  );

  const missing = computeShopMessageCost(
    counts({
      inbound: 1,
      outboundFreeformBuyer: 1,
      deliveredFreeform: 1,
      nonFailedOutbound: 1,
      outboundTemplateBuyer: 1,
      deliveredTemplates: 1,
    }),
    MESSAGING_RATES,
  );
  check(
    "null rate shows rate not set and partial total",
    missing.twilioGbp === "rate not set" &&
      missing.metaTemplatesGbp === "rate not set" &&
      missing.metaServiceGbp === 0 &&
      missing.numberRentalGbp === 1.8895 &&
      missing.totalGbp === "partial" &&
      missing.missingRates.includes("twilioFeePerMessageGbp") &&
      missing.missingRates.includes("metaUtilityTemplateRateGbp"),
    JSON.stringify(missing),
  );

  const april = londonMonthBounds("2026-04");
  check(
    "April 2026 starts at London midnight BST",
    april.startIso === "2026-03-31T23:00:00.000Z",
    april.startIso,
  );
  check(
    "message just before London April start is March",
    isInLondonMonth("2026-03-31T22:59:59.000Z", "2026-03") &&
      !isInLondonMonth("2026-03-31T22:59:59.000Z", "2026-04"),
  );
  check(
    "message at London April start is April",
    isInLondonMonth("2026-03-31T23:00:00.000Z", "2026-04") &&
      !isInLondonMonth("2026-03-31T23:00:00.000Z", "2026-03"),
  );
  const december = londonMonthBounds("2026-12");
  check(
    "December 2026 starts at London midnight GMT",
    december.startIso === "2026-12-01T00:00:00.000Z" &&
      december.endIso === "2027-01-01T00:00:00.000Z",
    JSON.stringify(december),
  );

  try {
    const slug = `zz-test-msgcost-${tag}`.slice(0, 48);
    if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
      throw new Error("refusing pilot");
    }
    const email = `zz-msgcost-${tag}@example.com`;
    const password = `ZzMsgCost-${tag}!aA1`;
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
        name: NAME,
        slug,
        stripe_subscription_status: "active",
        whatsapp_phone_e164: fakePhone(),
        seller_whatsapp_phone_e164: fakePhone(),
      })
      .select("id, whatsapp_phone_e164")
      .single();
    if (bErr) throw bErr;
    businessId = business.id as string;

    const month = "2026-12";
    const { startIso, endIso } = londonMonthBounds(month);
    const inMonth = "2026-12-10T12:00:00.000Z";
    const rows = [
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "inbound",
        normalised_text: "in-1",
        created_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "inbound",
        normalised_text: "in-deleted",
        created_at: inMonth,
        deleted_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "outbound",
        send_mode: "freeform",
        delivery_status: "sent",
        delivery_audience: "buyer",
        normalised_text: "ff-buyer",
        created_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "outbound",
        send_mode: "freeform",
        delivery_status: "sent",
        delivery_audience: "seller",
        normalised_text: "ff-seller",
        created_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "outbound",
        send_mode: "template",
        template_key: "order_dispatched",
        delivery_status: "sent",
        delivery_audience: "buyer",
        normalised_text: "tmpl-buyer",
        created_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "outbound",
        send_mode: "template",
        template_key: "seller_new_order",
        delivery_status: "sent",
        delivery_audience: "seller",
        normalised_text: "tmpl-seller",
        created_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "outbound",
        send_mode: "freeform",
        delivery_status: "failed",
        delivery_audience: "buyer",
        normalised_text: "ff-failed",
        created_at: inMonth,
      },
      {
        business_id: businessId,
        channel: "whatsapp",
        direction: "inbound",
        normalised_text: "outside-month",
        created_at: "2026-11-30T23:59:59.000Z",
      },
    ];
    const { error: mErr } = await admin.from("messages").insert(rows);
    if (mErr) throw mErr;

    const { data: fetched, error: fErr } = await admin
      .from("messages")
      .select(
        "business_id, direction, send_mode, template_key, delivery_status, delivery_audience, created_at",
      )
      .eq("business_id", businessId)
      .gte("created_at", startIso)
      .lt("created_at", endIso);
    if (fErr) throw fErr;

    const counted = countShopMessages(
      fetched ?? [],
      Boolean(business.whatsapp_phone_e164),
    );
    check(
      "throwaway shop December counts match the inserted set",
      counted.inbound === 2 &&
        counted.outboundFreeformBuyer === 1 &&
        counted.outboundFreeformSeller === 1 &&
        counted.outboundTemplateBuyer === 1 &&
        counted.outboundTemplateSeller === 1 &&
        counted.templatesByKey.order_dispatched?.buyer === 1 &&
        counted.templatesByKey.seller_new_order?.seller === 1 &&
        counted.failedOutbound === 1 &&
        counted.deliveredFreeform === 2 &&
        counted.deliveredTemplates === 2 &&
        counted.nonFailedOutbound === 4 &&
        counted.hasWhatsappNumber === true,
      JSON.stringify(counted),
    );
  } catch (err) {
    console.error("verify-message-cost-report crashed:", err);
    exitCode = 1;
  } finally {
    if (businessId) {
      await admin.from("messages").delete().eq("business_id", businessId);
      await admin.from("customers").delete().eq("business_id", businessId);
      await admin.from("businesses").delete().eq("id", businessId);
    }
    if (userId) await admin.auth.admin.deleteUser(userId).catch(() => {});
  }

  if (businessId) {
    const leftoverBiz = await admin
      .from("businesses")
      .select("id")
      .eq("id", businessId);
    const leftoverMsg = await admin
      .from("messages")
      .select("id")
      .eq("business_id", businessId);
    check(
      "throwaway shop and messages deleted",
      (leftoverBiz.data ?? []).length === 0 &&
        (leftoverMsg.data ?? []).length === 0,
    );
  } else {
    check("throwaway shop and messages deleted", false, "shop was not created");
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed, ${skipped.length} skipped (${results.length} total)`,
  );
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed > 0) exitCode = 1;
  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
