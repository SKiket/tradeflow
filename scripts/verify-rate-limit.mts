/**
 * Step 55e — public route rate limits.
 * Throwaway ZZ-TEST-RATELIM-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 * DB cases skip until 20261229103000_rate_limit.sql is applied.
 *
 *   npx --yes tsx scripts/verify-rate-limit.mts
 */
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const PORT = "3056";
const BASE = `http://localhost:${PORT}`;
const MIGRATION = "supabase/migrations/20261229103000_rate_limit.sql";

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const tline = line.trim();
    if (!tline || tline.startsWith("#")) continue;
    const eq = tline.indexOf("=");
    if (eq === -1) continue;
    let v = tline.slice(eq + 1);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[tline.slice(0, eq)] = v;
  }
  return env;
}

for (const [k, v] of Object.entries(loadEnv())) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";
process.env.RATE_LIMIT_DISABLED = "false";
process.env.SHIPPO_WEBHOOK_SECRET = `zz_${randomBytes(16).toString("hex")}`;

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (!stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { RATE_LIMITS } = await import("../src/lib/rate-limit/limits.ts");
const limiter = await import("../src/lib/rate-limit/index.ts");
const { countWebhook, webhookWatchKey } = await import("../src/lib/rate-limit/webhook-watch.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { trackingUrl } = await import("../src/lib/storefront/url.ts");

const admin = createAdminClient();
const stripe = new Stripe(stripeKey, { apiVersion: "2026-06-24.dahlia" });
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-RATELIM-${tag}`;
const slug = `zz-test-ratelim-${tag}`.slice(0, 48);
const ipPrefix = `2001:db8:${randomBytes(2).toString("hex")}:${randomBytes(2).toString("hex")}`;
const keys = new Set<string>();

const results: boolean[] = [];
let skipped = 0;

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const src = (path: string) => readFileSync(resolve(root, path), "utf8");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let ipSeq = 0;
const nextIp = () => `${ipPrefix}::${(++ipSeq).toString(16)}`;
let phoneSeq = Math.floor(Math.random() * 9000);
const fakePhone = () => `+44770095${String((phoneSeq += 1) % 10000).padStart(4, "0")}`;
const newRef = () => {
  const ref = `TF-RL${randomBytes(4).toString("hex").toUpperCase()}`;
  keys.add(limiter.tokenFailureKey(ref));
  return ref;
};

async function hit(path: string, ip: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    redirect: "manual",
    ...init,
    headers: { "x-forwarded-for": ip, ...(init.headers as Record<string, string>) },
    signal: AbortSignal.timeout(CHECK_MS),
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const postJson = (path: string, ip: string, body: unknown) =>
  hit(path, ip, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function assert429(res: { status: number; headers: Headers; body: string }, label: string) {
  assert(res.status === 429, `${label} status ${res.status}`);
  assert(Number(res.headers.get("retry-after")) > 0, `${label} missing Retry-After`);
  assert(/noindex/.test(res.headers.get("x-robots-tag") ?? ""), `${label} missing noindex`);
}

const windowStart = (seconds: number, now = Date.now()) =>
  new Date(Math.floor(now / 1000 / seconds) * seconds * 1000).toISOString();

/** Avoid crossing a fixed-window boundary in the middle of a check. */
async function freshWindow(seconds: number, need = 20) {
  const left = seconds - ((Date.now() / 1000) % seconds);
  if (left < need) await sleep(left * 1000 + 1500);
}

async function seed(key: string, seconds: number, hits: number) {
  keys.add(key);
  const { error } = await admin
    .from("rate_limit_hits")
    .upsert({ key, window_start: windowStart(seconds), hits });
  if (error) throw error;
}

async function hitsFor(key: string) {
  const { data, error } = await admin.from("rate_limit_hits").select("hits").eq("key", key);
  if (error) throw error;
  return (data ?? []).reduce((sum, row) => sum + Number(row.hits), 0);
}

let server: ReturnType<typeof spawn> | null = null;
async function startServer() {
  server = spawn(process.execPath, [resolve(root, "node_modules/next/dist/bin/next"), "dev", "-p", PORT], {
    cwd: root,
    env: { ...process.env },
    stdio: "ignore",
    windowsHide: true,
  });
  for (let i = 0; i < 90; i += 1) {
    if (await fetch(`${BASE}/login`).then((r) => r.ok || r.status === 307, () => false)) return;
    await sleep(1000);
  }
  throw new Error("local server did not start");
}
function stopServer() {
  if (!server?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
  } else {
    server.kill("SIGTERM");
  }
  server = null;
}

async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await admin.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}

const email = `${slug}@example.com`;
const password = `ZzRate-${tag}!aA1`;
let userId = "";
let businessId = "";
let accountId = "";
let variantId = "";
let productId = "";
let orderRef = "";
let token = "";

async function createShop() {
  if (slug === PILOT_SLUG || !slug.startsWith("zz-test-ratelim-")) throw new Error("refusing");
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  userId = data.user.id;
  businessId = await insert("businesses", {
    owner_user_id: userId,
    name: NAME,
    slug,
    stripe_subscription_status: "active",
    whatsapp_phone_e164: fakePhone(),
    delivery_collect_enabled: true,
    delivery_standard_enabled: true,
    dispatch_address_line1: "27 Old Gloucester Street",
    dispatch_city: "London",
    dispatch_postcode: "WC1N 3AX",
  });
  productId = await insert("products", { business_id: businessId, name: `ZZ Rate Tea ${tag}`, price_pence: 1200, active: true });
  variantId = await insert("product_variants", {
    business_id: businessId,
    product_id: productId,
    label: "Default",
    stock_quantity: 20,
    reserved_quantity: 0,
    track_inventory: false,
    weight_grams: 200,
  });
  const customerId = await insert("customers", {
    business_id: businessId,
    phone_e164: fakePhone(),
    name: `${NAME} buyer`,
    preferred_language: "en",
  });
  orderRef = newRef();
  const orderId = await insert("orders", {
    business_id: businessId,
    customer_id: customerId,
    thread_id: randomUUID(),
    channel: "whatsapp",
    status: "PAID",
    total_pence: 1200,
    order_ref: orderRef,
    delivery_method: "delivery",
    delivery_fee_pence: 350,
  });
  const { data: row } = await admin.from("orders").select("tracking_token").eq("id", orderId).single();
  token = row?.tracking_token as string;
}

async function connectStripe() {
  const account = await stripe.accounts.create({
    type: "custom",
    country: "GB",
    email,
    business_type: "individual",
    capabilities: { transfers: { requested: true } },
    business_profile: { mcc: "5734", product_description: "Jelillow test seller", url: "https://jelillow.com" },
    individual: {
      first_name: "Test",
      last_name: "Seller",
      email,
      phone: "+447700904001",
      dob: { day: 1, month: 1, year: 1990 },
      address: { line1: "10 Downing Street", city: "London", postal_code: "SW1A 2AA", country: "GB" },
    },
    external_account: {
      object: "bank_account",
      country: "GB",
      currency: "gbp",
      account_holder_name: "Test Seller",
      account_holder_type: "individual",
      routing_number: "108800",
      account_number: "00012345",
    },
    tos_acceptance: { date: Math.floor(Date.now() / 1000), ip: "127.0.0.1" },
  });
  accountId = account.id;
  let transfers = account.capabilities?.transfers;
  for (let i = 0; i < 20 && transfers !== "active"; i += 1) {
    await sleep(1500);
    transfers = (await stripe.accounts.retrieve(accountId)).capabilities?.transfers;
  }
  assert(transfers === "active", `connected account transfers ${transfers}`);
  const { error } = await admin
    .from("businesses")
    .update({ stripe_connected_account_id: accountId, stripe_charges_enabled: true, stripe_transfers_capability_active: true })
    .eq("id", businessId);
  if (error) throw error;
}

async function cleanup() {
  if (businessId) {
    const { data: orders } = await admin.from("orders").select("stripe_checkout_session_id").eq("business_id", businessId);
    for (const o of orders ?? []) {
      if (o.stripe_checkout_session_id) await stripe.checkout.sessions.expire(o.stripe_checkout_session_id).catch(() => {});
    }
    for (const table of ["pending_replays", "inventory_movements", "order_shipments", "order_items", "order_status_history", "messages", "product_images", "product_variants", "products", "orders", "customers"]) {
      await admin.from(table).delete().eq("business_id", businessId);
    }
    const { error } = await admin.from("businesses").delete().eq("id", businessId);
    if (error) throw error;
  }
  if (userId) await admin.auth.admin.deleteUser(userId).catch(() => {});
  if (accountId) await stripe.accounts.del(accountId).catch((err) => console.error(`cleanup account: ${(err as Error).message}`));
}

function local(url: string) {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
}

async function postWhatsApp(to: string) {
  const url = `${BASE}/api/webhooks/ingress`;
  const params: Record<string, string> = {
    From: `whatsapp:${fakePhone()}`,
    To: `whatsapp:${to}`,
    Body: "hello",
    MessageSid: `SMzz${randomUUID().replace(/-/g, "")}`,
    NumMedia: "0",
  };
  let data = url;
  for (const key of Object.keys(params).sort()) data += key + params[key];
  const signature = createHmac("sha1", process.env.TWILIO_AUTH_TOKEN ?? "").update(data, "utf8").digest("base64");
  return hit("/api/webhooks/ingress", nextIp(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature, "X-TradeFlow-Verify": "1" },
    body: new URLSearchParams(params).toString(),
  });
}

const postShippo = () =>
  postJson(`/api/webhooks/shippo?token=${process.env.SHIPPO_WEBHOOK_SECRET}`, nextIp(), { event: "zz_test", event_id: randomUUID() });

async function unusedNumber() {
  for (;;) {
    const n = fakePhone();
    const { data } = await admin.from("businesses").select("id").eq("whatsapp_phone_e164", n).limit(1);
    if (!data?.length) return n;
  }
}

async function withFetch(stub: () => Promise<Response>, fn: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return /check_rate_limit|rate_limit_hits/.test(url) ? stub() : original(input, init);
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const DB_CASES = [
  "requests under the limit pass and the next returns 429 with Retry-After",
  "every limited route returns 429 once its window is full",
  "different IPs are counted separately",
  "the window resets",
  "failed token attempts cap one order reference across IPs",
  "429 body is identical for an existing and a made-up order reference",
  "anon and authenticated cannot execute check_rate_limit",
  "old rows are cleaned up",
  "ingress and shippo webhooks pass above the monitoring threshold",
];

async function main() {
  let ready = false;
  try {
    await check("migration defines a service-role-only limiter", () => {
      const sql = src(MIGRATION);
      assert(/CREATE TABLE IF NOT EXISTS public\.rate_limit_hits/.test(sql), "table");
      assert(/PRIMARY KEY \(key, window_start\)/.test(sql), "primary key");
      assert(/ENABLE ROW LEVEL SECURITY/.test(sql) && !/CREATE POLICY/i.test(sql), "RLS");
      assert(/ON CONFLICT \(key, window_start\) DO UPDATE SET hits = r\.hits \+ 1/.test(sql), "upsert");
      assert(/v_hits <= p_limit/.test(sql), "allowed rule");
      assert(/random\(\) < 0\.01/.test(sql) && /interval '1 hour'/.test(sql), "cleanup");
      assert(/SECURITY DEFINER\s+SET search_path/.test(sql), "definer");
      assert(/REVOKE ALL ON FUNCTION public\.check_rate_limit\(text, int, int\) FROM PUBLIC, anon, authenticated/.test(sql), "revoke");
      assert(/GRANT EXECUTE ON FUNCTION public\.check_rate_limit\(text, int, int\) TO service_role/.test(sql), "grant");
      assert(!/\b(DROP|TRUNCATE)\b/i.test(sql), "not additive");
    });

    await check("limits match the agreed numbers", () => {
      const expected: Record<string, [number, number]> = {
        tracking: [15, 60],
        returnRequest: [5, 600],
        tokenFailures: [5, 900],
        checkoutMinute: [5, 60],
        checkoutHour: [30, 3600],
        slugAvailable: [10, 60],
        pay: [15, 60],
        storefront: [60, 60],
        internalTest: [10, 60],
        webhookWatch: [300, 60],
        webhookWarn: [1, 3600],
      };
      for (const [name, [limit, windowSeconds]] of Object.entries(expected)) {
        const got = RATE_LIMITS[name as keyof typeof RATE_LIMITS];
        assert(got?.limit === limit && got.windowSeconds === windowSeconds, name);
      }
    });

    await check("client IP and key building", () => {
      assert(limiter.clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2", "x-real-ip": "3.3.3.3" })) === "1.1.1.1", "forwarded");
      assert(limiter.clientIp(new Headers({ "x-real-ip": "3.3.3.3" })) === "3.3.3.3", "real");
      assert(limiter.clientIp(new Headers()) === "unknown", "unknown");
      assert(limiter.rateLimitKey("r", "1.1.1.1", "id") === "r:1.1.1.1:id", "identity");
      assert(limiter.tokenFailureKey("%54F-ABCD") === limiter.tokenFailureKey("TF-ABCD"), "ref normalisation");
    });

    await check("429 response is localised and noindex", async () => {
      const en = limiter.tooManyRequests(30, new Headers({ "accept-language": "en-GB" }), "page");
      const fr = limiter.tooManyRequests(30, new Headers({ "accept-language": "fr-FR,fr;q=0.9" }), "page");
      const api = limiter.tooManyRequests(30, new Headers(), "api");
      assert(en.status === 429 && en.headers.get("retry-after") === "30", "status");
      assert(/noindex/.test(en.headers.get("x-robots-tag") ?? ""), "noindex");
      assert((await en.text()) === "Please wait a moment and try again.", "en");
      assert((await fr.text()).startsWith("Veuillez patienter"), "fr");
      assert(((await api.json()) as { error: string }).error === "Please wait a moment and try again.", "api");
    });

    await check("test-only skip is ignored in production", () => {
      const prev = process.env.VERCEL_ENV;
      process.env.RATE_LIMIT_DISABLED = "true";
      try {
        delete process.env.VERCEL_ENV;
        assert(limiter.rateLimitDisabled(), "local skip off");
        process.env.VERCEL_ENV = "production";
        assert(!limiter.rateLimitDisabled(), "production honoured skip");
      } finally {
        process.env.RATE_LIMIT_DISABLED = "false";
        if (prev === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = prev;
      }
    });

    await check("limiter fails open on a missing function or database error", async () => {
      const h = new Headers({ "x-forwarded-for": nextIp() });
      const missing = async () =>
        Response.json({ code: "PGRST202", message: "Could not find the function public.check_rate_limit" }, { status: 404 });
      const broken = async () => Response.json({ code: "XX000", message: "db down" }, { status: 500 });
      const thrown = async () => {
        throw new Error("network down");
      };
      for (const stub of [missing, broken, thrown]) {
        await withFetch(stub, async () => {
          assert((await limiter.rateLimit("zz", 1, 60, undefined, h)).allowed, "rateLimit blocked");
          assert((await limiter.tokenFailuresBlocked("TF-ZZZZ")).allowed, "tokenFailures blocked");
          assert((await limiter.limitRequest({ headers: h }, "pay")) === null, "limitRequest blocked");
          assert((await countWebhook("whatsapp:zz")) === false, "webhook watch");
        });
      }
    });

    await check("limits run before order lookups and webhooks are only watched", () => {
      const ret = src("src/app/api/t/[orderRef]/return/route.ts");
      assert(ret.indexOf("limitTracking(") < ret.indexOf("hasTrackingAccess("), "return order");
      const co = src("src/app/api/storefront/checkout/route.ts");
      assert(co.indexOf("limitRequest(") < co.indexOf("placeStorefrontOrder("), "checkout order");
      for (const file of ["src/app/api/webhooks/ingress/route.ts", "src/app/api/webhooks/shippo/route.ts"]) {
        const code = src(file);
        assert(/watchWebhook\(/.test(code) && !/limitRequest|rateLimit\(|429/.test(code), file);
      }
      assert(!/webhooks|dashboard/.test(src("src/lib/rate-limit/index.ts")), "scope");
    });

    const probe = await admin.from("rate_limit_hits").select("key").limit(1);
    ready = !probe.error;
    if (probe.error && !/rate_limit_hits|schema cache|does not exist/i.test(probe.error.message)) throw probe.error;

    await createShop();
    await startServer();

    await check("tracking page with the right token still loads", async () => {
      const res = await hit(local(trackingUrl(orderRef, token)), nextIp());
      assert(res.status === 200 && res.body.includes(orderRef), `status ${res.status}`);
    });

    await check("storefront checkout on a throwaway shop still works", async () => {
      await connectStripe();
      const res = await postJson("/api/storefront/checkout", nextIp(), {
        businessId,
        customerName: "ZZ Rate Buyer",
        customerPhone: fakePhone(),
        items: [{ variantId, quantity: 1 }],
      });
      const json = JSON.parse(res.body) as { ok?: boolean; checkoutUrl?: string };
      assert(res.status === 200 && json.ok && json.checkoutUrl?.startsWith("https://checkout.stripe.com/"), `status ${res.status} ${res.body.slice(0, 160)}`);
    });

    if (!ready) {
      await check("webhooks pass while the limiter table is absent", async () => {
        const wa = await postWhatsApp(await unusedNumber());
        const sh = await postShippo();
        assert(wa.status === 200 && sh.status === 200, `wa ${wa.status} shippo ${sh.status}`);
      });
      for (const name of DB_CASES) {
        skipped += 1;
        console.warn(`SKIP  ${name} — rate_limit migration not applied`);
      }
      return;
    }

    await check(DB_CASES[0], async () => {
      const path = `/api/onboarding/slug-available?slug=${slug}`;
      await hit(path, nextIp());
      await freshWindow(60, 25);
      const ip = nextIp();
      for (let i = 0; i < RATE_LIMITS.slugAvailable.limit; i += 1) {
        const res = await hit(path, ip);
        assert(res.status === 200, `request ${i + 1} status ${res.status}`);
      }
      assert429(await hit(path, ip), "limit+1");
    });

    await check(DB_CASES[1], async () => {
      await freshWindow(60, 30);
      const cases: Array<[keyof typeof RATE_LIMITS, (ip: string) => ReturnType<typeof hit>]> = [
        ["tracking", (ip) => hit(local(trackingUrl(orderRef, token)), ip)],
        ["tracking", (ip) => hit(`/t/${orderRef}/return-slip?k=${token}`, ip)],
        ["returnRequest", (ip) => postJson(`/api/t/${orderRef}/return`, ip, { k: token })],
        ["checkoutMinute", (ip) => postJson("/api/storefront/checkout", ip, {})],
        ["checkoutHour", (ip) => postJson("/api/storefront/checkout", ip, {})],
        ["pay", (ip) => hit("/pay/success", ip)],
        ["pay", (ip) => hit("/pay/cancelled", ip)],
        ["storefront", (ip) => hit(`/s/${slug}`, ip)],
        ["storefront", (ip) => hit(`/s/${slug}/p/${productId}`, ip)],
        ["internalTest", (ip) => hit("/api/internal/test-payment-intent", ip)],
      ];
      for (const [name, call] of cases) {
        const ip = nextIp();
        const { limit, windowSeconds } = RATE_LIMITS[name];
        await seed(limiter.rateLimitKey(name, ip), windowSeconds, limit);
        assert429(await call(ip), name);
      }
    });

    await check(DB_CASES[2], async () => {
      const a = nextIp();
      const b = nextIp();
      const key = `zz-test-${tag}-ip`;
      const call = (ip: string) => limiter.rateLimit(key, 1, 3600, undefined, new Headers({ "x-forwarded-for": ip }));
      assert((await call(a)).allowed, "a first");
      assert(!(await call(a)).allowed, "a second");
      assert((await call(b)).allowed, "b first");
    });

    await check(DB_CASES[3], async () => {
      const key = `zz-test-${tag}-reset`;
      keys.add(key);
      await freshWindow(5, 4);
      assert((await limiter.countHit(key, 1, 5)).allowed, "first");
      const second = await limiter.countHit(key, 1, 5);
      assert(!second.allowed && second.retryAfter <= 5, "second");
      await sleep(second.retryAfter * 1000 + 500);
      assert((await limiter.countHit(key, 1, 3)).allowed, "after reset");
    });

    await check(DB_CASES[4], async () => {
      await freshWindow(RATE_LIMITS.tokenFailures.windowSeconds, 40);
      const key = limiter.tokenFailureKey(orderRef);
      await admin.from("rate_limit_hits").delete().eq("key", key);
      const wrong = "f".repeat(32);
      const attempts = [
        () => hit(`/t/${orderRef}`, nextIp()),
        () => hit(`/t/${orderRef}?k=${wrong}`, nextIp()),
        () => hit(`/t/${orderRef}/return-slip?k=${wrong}`, nextIp()),
        () => postJson(`/api/t/${orderRef}/return`, nextIp(), { k: wrong }),
        () => hit(`/t/${orderRef}?k=${wrong}`, nextIp()),
      ];
      for (const [i, attempt] of attempts.entries()) {
        const res = await attempt();
        assert(res.status === 404, `attempt ${i + 1} status ${res.status}`);
        assert((await hitsFor(key)) === i + 1, `attempt ${i + 1} counted ${await hitsFor(key)}`);
      }
      assert429(await hit(`/t/${orderRef}?k=${wrong}`, nextIp()), "sixth attempt");
      assert429(await hit(local(trackingUrl(orderRef, token)), nextIp()), "correct token while blocked");
      assert429(await postJson(`/api/t/${orderRef}/return`, nextIp(), { k: token }), "return API while blocked");
      const { error } = await admin
        .from("rate_limit_hits")
        .update({ window_start: windowStart(900, Date.now() - 900_000) })
        .eq("key", key);
      if (error) throw error;
      const after = await hit(local(trackingUrl(orderRef, token)), nextIp());
      assert(after.status === 200, `after window ${after.status}`);
    });

    await check(DB_CASES[5], async () => {
      await freshWindow(60, 20);
      const ip = nextIp();
      await seed(limiter.rateLimitKey("tracking", ip), 60, RATE_LIMITS.tracking.limit);
      const madeUp = newRef();
      const real = await hit(`/t/${orderRef}`, ip);
      const fake = await hit(`/t/${madeUp}`, ip);
      assert429(real, "real");
      assert429(fake, "made-up");
      assert(real.body === fake.body, "IP-limit bodies differ");
      await freshWindow(900, 20);
      for (const ref of [orderRef, madeUp]) await seed(limiter.tokenFailureKey(ref), 900, RATE_LIMITS.tokenFailures.limit);
      const real2 = await hit(`/t/${orderRef}`, nextIp());
      const fake2 = await hit(`/t/${madeUp}`, nextIp());
      assert429(real2, "real ref cap");
      assert429(fake2, "made-up ref cap");
      assert(real2.body === fake2.body, "ref-cap bodies differ");
      await admin.from("rate_limit_hits").delete().eq("key", limiter.tokenFailureKey(orderRef));
    });

    await check(DB_CASES[6], async () => {
      const make = () =>
        createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
      const anon = make();
      const user = make();
      const { error: signIn } = await user.auth.signInWithPassword({ email, password });
      if (signIn) throw signIn;
      const key = `zz-test-${tag}-perm`;
      keys.add(key);
      for (const [label, client] of [["anon", anon], ["authenticated", user]] as const) {
        const { error } = await client.rpc("check_rate_limit", { p_key: key, p_limit: 1, p_window_seconds: 60 });
        assert(error?.code === "42501", `${label} rpc ${error?.code ?? "allowed"}`);
        const rows = await client.from("rate_limit_hits").select("key").limit(1);
        assert(rows.error || !rows.data?.length, `${label} read table`);
      }
      assert((await hitsFor(key)) === 0, "row written");
    });

    await check(DB_CASES[7], async () => {
      const old = `zz-test-${tag}-old`;
      const live = `zz-test-${tag}-live`;
      keys.add(old);
      keys.add(live);
      const { error } = await admin
        .from("rate_limit_hits")
        .insert({ key: old, window_start: new Date(Date.now() - 2 * 3600_000).toISOString(), hits: 1 });
      if (error) throw error;
      for (let batch = 0; batch < 30 && (await hitsFor(old)) > 0; batch += 1) {
        await Promise.all(Array.from({ length: 40 }, () => limiter.countHit(live, 1_000_000, 3600)));
      }
      assert((await hitsFor(old)) === 0, "old row remains");
      assert((await hitsFor(live)) > 0, "live row removed");
    });

    await check(DB_CASES[8], async () => {
      await freshWindow(60, 30);
      const number = await unusedNumber();
      const wa = webhookWatchKey("whatsapp", number);
      const sh = webhookWatchKey("shippo");
      for (const id of [wa, sh]) {
        await admin.from("rate_limit_hits").delete().eq("key", `webhookWarn:${id}`);
        keys.add(`webhookWarn:${id}`);
        await seed(`webhookWatch:${id}`, 60, RATE_LIMITS.webhookWatch.limit);
      }
      const waRes = await postWhatsApp(number);
      const shRes = await postShippo();
      assert(waRes.status === 200 && JSON.parse(waRes.body).reason === "unresolved_business", `ingress ${waRes.status}`);
      assert(shRes.status === 200 && JSON.parse(shRes.body).ok === true, `shippo ${shRes.status}`);
      for (const id of [wa, sh]) {
        for (let i = 0; i < 20 && (await hitsFor(`webhookWarn:${id}`)) === 0; i += 1) await sleep(250);
        assert((await hitsFor(`webhookWarn:${id}`)) === 1, `${id} warning not recorded`);
        assert((await countWebhook(id)) === false, `${id} warned twice`);
      }
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    stopServer();
    try {
      await cleanup();
      if (ready) {
        await admin.from("rate_limit_hits").delete().in("key", [...keys]);
        await admin.from("rate_limit_hits").delete().like("key", `%${ipPrefix}%`);
        const { count } = await admin.from("rate_limit_hits").select("key", { count: "exact", head: true }).like("key", `%${ipPrefix}%`);
        if (count) throw new Error("rate limit rows remain");
      }
    } catch (err) {
      results.push(false);
      console.error(`FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
    }
    const { data: leftover } = await admin.from("businesses").select("slug").eq("slug", slug);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  cleanup leftover shop");
    }
    const passed = results.filter(Boolean).length;
    const failed = results.length - passed;
    console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
    process.exit(failed ? 1 : 0);
  }
}

void main();
