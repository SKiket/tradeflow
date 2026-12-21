/**
 * Step 39 — sender guard: never send to or from reserved test numbers,
 * or from a zz-test- shop, even in production.
 * Throwaway tagged shops only. Never touches herbal-tisane-shop.
 * In-process. TWILIO_DRY_RUN forced. No network.
 *
 *   npx --yes tsx scripts/verify-sender-guard.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { allowSimulationHooks } from "../src/lib/api/runtime-env.ts";
import {
  isReservedTestNumber,
  isZzTestShopSlug,
} from "../src/lib/channels/send/reserved-test-number.ts";
import {
  clearLastTwilioRequest,
  getLastTwilioRequest,
  sendWhatsAppMessage,
  setTwilioPosterForTests,
} from "../src/lib/channels/send/twilio-whatsapp.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const REAL_FROM = "+447782238616";
const OUTSIDE_TO = "+447700911111";
const RESERVED_FROM = "+447700900901";
const RESERVED_TO = "+447700900902";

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
delete process.env.TWILIO_SIMULATE_ERROR;
delete process.env.FORCE_REAL_SEND;

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-GUARD-${tag}`;

type Shop = {
  userId: string;
  businessId: string;
  slug: string;
  fromPhone: string;
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];
const skipped: string[] = [];
const shops: Shop[] = [];
const logs: string[] = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(name: string, detail = "") {
  skipped.push(name);
  console.log(`SKIP  ${name}${detail ? ` — ${detail}` : ""}`);
}
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass(name, detail);
  else fail(name, detail);
}

async function phoneTaken(phone: string): Promise<boolean> {
  const { data } = await admin
    .from("businesses")
    .select("id, slug")
    .eq("whatsapp_phone_e164", phone)
    .maybeSingle();
  if (data?.slug === PILOT_SLUG) return true;
  return Boolean(data?.id);
}

async function unusedReserved(preferred: string): Promise<string> {
  if (!(await phoneTaken(preferred))) return preferred;
  for (let n = 800; n <= 999; n += 1) {
    const phone = `+447700900${String(n).padStart(3, "0")}`;
    if (!(await phoneTaken(phone))) return phone;
  }
  throw new Error("no free reserved WhatsApp number");
}

async function unusedOutside(preferred: string): Promise<string> {
  if (!(await phoneTaken(preferred))) return preferred;
  for (let n = 200; n <= 250; n += 1) {
    const phone = `+447700911${String(n).padStart(3, "0")}`;
    if (!(await phoneTaken(phone))) return phone;
  }
  throw new Error("no free outside-range WhatsApp number");
}

async function createShop(slug: string, fromPhone: string): Promise<Shop> {
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `${slug}@example.com`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password: `ZzGuard-${tag}!aA1`,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: `${NAME}-${slug}`,
      slug,
      stripe_subscription_status: "active",
      whatsapp_phone_e164: fromPhone,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  const shop: Shop = {
    userId,
    businessId: business.id as string,
    slug,
    fromPhone,
  };
  shops.push(shop);
  return shop;
}

async function deleteShop(shop: Shop) {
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
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function persistedStatus(messageId: string): Promise<{
  delivery_status: string | null;
  reason: string | null;
}> {
  const { data } = await admin
    .from("messages")
    .select("delivery_status, raw_payload")
    .eq("id", messageId)
    .maybeSingle();
  const raw =
    data?.raw_payload && typeof data.raw_payload === "object"
      ? (data.raw_payload as Record<string, unknown>)
      : {};
  return {
    delivery_status: (data?.delivery_status as string | null) ?? null,
    reason: typeof raw.reason === "string" ? raw.reason : null,
  };
}

function logHasFullPhone(line: string): boolean {
  return /\+4477\d{9}/.test(line) || /4477\d{9}/.test(line);
}

async function sendOnce(
  shop: Shop,
  toPhone: string,
  text: string,
): Promise<{
  simulated: boolean;
  deliveryStatus: string;
  messageId: string;
  lastRequest: ReturnType<typeof getLastTwilioRequest>;
}> {
  clearLastTwilioRequest();
  const result = await sendWhatsAppMessage({
    businessId: shop.businessId,
    toPhoneE164: toPhone,
    text,
    supabase: admin,
  });
  return {
    simulated: result.simulated,
    deliveryStatus: result.deliveryStatus,
    messageId: result.messageId,
    lastRequest: getLastTwilioRequest(),
  };
}

async function assertBlocked(params: {
  label: string;
  shop: Shop;
  toPhone: string;
  rule: string;
}) {
  setTwilioPosterForTests(async () => {
    throw new Error("poster called; guard should have blocked");
  });
  const sent = await sendOnce(params.shop, params.toPhone, params.label);
  const row = await persistedStatus(sent.messageId);
  check(
    `${params.label} blocked`,
    sent.simulated &&
      sent.deliveryStatus === "simulated" &&
      sent.lastRequest === null,
    `status=${sent.deliveryStatus} simulated=${sent.simulated}`,
  );
  check(
    `${params.label} persisted simulated`,
    row.delivery_status === "simulated" && row.reason === params.rule,
    `status=${row.delivery_status} reason=${row.reason}`,
  );
}

async function main() {
  const originalInfo = console.info;
  console.info = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
    originalInfo.apply(console, args);
  };

  try {
    check("reserved +447700900000", isReservedTestNumber("+447700900000"));
    check("reserved +447700900999", isReservedTestNumber("+447700900999"));
    check(
      "whatsapp: prefix still reserved",
      isReservedTestNumber("whatsapp:+447700900111"),
    );
    check(
      "wider +447700911111 is not reserved",
      !isReservedTestNumber(OUTSIDE_TO),
    );
    check(
      "real UK number is not reserved",
      !isReservedTestNumber(REAL_FROM),
    );
    check("zz-test- slug matches", isZzTestShopSlug("zz-test-guard"));
    check("normal slug does not match", !isZzTestShopSlug("guard-ok"));
    check("sys- slug does not match", !isZzTestShopSlug("sys-leftover"));

    const reservedFrom = await unusedReserved(RESERVED_FROM);
    const reservedTo = await unusedReserved(RESERVED_TO);
    const outsideFromTo = await unusedOutside("+447700911112");
    const outsideFromSlug = await unusedOutside("+447700911113");
    const realFromFree = !(await phoneTaken(REAL_FROM));

    const fromShop = await createShop(
      `guard-from-${tag}`.slice(0, 48),
      reservedFrom,
    );
    const toShop = await createShop(
      `guard-to-${tag}`.slice(0, 48),
      outsideFromTo,
    );
    const slugShop = await createShop(
      `zz-test-guard-${tag}`.slice(0, 48),
      outsideFromSlug,
    );

    await assertBlocked({
      label: "reserved From",
      shop: fromShop,
      toPhone: OUTSIDE_TO,
      rule: "reserved_from",
    });
    await assertBlocked({
      label: "reserved To",
      shop: toShop,
      toPhone: reservedTo,
      rule: "reserved_to",
    });
    await assertBlocked({
      label: "zz-test- slug",
      shop: slugShop,
      toPhone: OUTSIDE_TO,
      rule: "zz_test_slug",
    });

    if (!realFromFree) {
      skip(
        "both ends outside range pass through",
        "from number already on a shop",
      );
      skip("normal slug not blocked", "from number already on a shop");
    } else {
      const okShop = await createShop(`guard-ok-${tag}`.slice(0, 48), REAL_FROM);
      setTwilioPosterForTests(null);
      process.env.TWILIO_DRY_RUN = "true";
      const sent = await sendOnce(okShop, OUTSIDE_TO, "pass through");
      const row = await persistedStatus(sent.messageId);
      check(
        "both ends outside range pass through",
        sent.deliveryStatus === "sent" &&
          sent.lastRequest !== null &&
          sent.lastRequest.from.includes(REAL_FROM) &&
          sent.lastRequest.to.includes(OUTSIDE_TO) &&
          !isReservedTestNumber(REAL_FROM) &&
          !isReservedTestNumber(OUTSIDE_TO),
        `status=${sent.deliveryStatus} last=${sent.lastRequest ? "set" : "null"}`,
      );
      check(
        "normal slug not blocked",
        sent.deliveryStatus !== "simulated" && row.delivery_status === "sent",
        `status=${row.delivery_status}`,
      );
    }

    const guardLogs = logs.filter((line) =>
      line.includes("[whatsapp-send] Guard blocked send"),
    );
    check(
      "guard log is one concise line per block",
      guardLogs.length >= 3 &&
        guardLogs.every(
          (line) =>
            line.includes("business=") &&
            line.includes("rule=") &&
            !logHasFullPhone(line),
        ),
      `lines=${guardLogs.length}`,
    );

    const previousVercel = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = "production";
    try {
      check(
        "production-like: simulation hooks off",
        allowSimulationHooks() === false,
      );
      await assertBlocked({
        label: "production-like reserved From",
        shop: fromShop,
        toPhone: OUTSIDE_TO,
        rule: "reserved_from",
      });
      await assertBlocked({
        label: "production-like reserved To",
        shop: toShop,
        toPhone: reservedTo,
        rule: "reserved_to",
      });
      await assertBlocked({
        label: "production-like zz-test- slug",
        shop: slugShop,
        toPhone: OUTSIDE_TO,
        rule: "zz_test_slug",
      });
    } finally {
      if (previousVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = previousVercel;
    }
  } finally {
    console.info = originalInfo;
    setTwilioPosterForTests(null);
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nNUMBERS  passed=${passed} failed=${failed} skipped=${skipped.length}`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("verify-sender-guard crashed:", err);
  process.exit(1);
});
