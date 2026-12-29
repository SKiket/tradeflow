/**
 * Step 55b — buyer tracking, return slip and return request need ?k=<token>.
 * Throwaway ZZ-TEST-TRACKTOK-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only. Stripe TEST only.
 * DB cases skip until 20261229093000_tracking_token.sql is applied.
 *
 *   npx --yes tsx scripts/verify-tracking-token.mts
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createServerClient } from "@supabase/ssr";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;
const PORT = "3055";
const BASE = `http://localhost:${PORT}`;
const MIGRATION = "supabase/migrations/20261229093000_tracking_token.sql";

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

const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  console.error("Abort: STRIPE_SECRET_KEY must start with sk_test_");
  process.exit(1);
}

const { trackingUrl, returnSlipUrl } = await import("../src/lib/storefront/url.ts");
const { trackingTokenMatches, loadTrackingToken } = await import("../src/lib/tracking/token.ts");
const { buildDispatchMessage, buildDeliverMessage, dispatchOrder, deliverOrder, markReadyForCollection } =
  await import("../src/lib/orders/dispatch-order.ts");
const { collectReadyMessage } = await import("../src/lib/orders/collect-details.ts");
const { collectionReminderText } = await import("../src/lib/orders/collection-reminders.ts");
const { runCollectionReminders } = await import("../src/lib/cron/collection-reminders.ts");
const { buyerReturnApprovedMessage, decideReturn } = await import("../src/lib/orders/request-return.ts");
const { fulfilPaidOrder } = await import("../src/lib/orders/fulfil-order.ts");
const { lateNoticeText } = await import("../src/lib/orders/late-notice.ts");
const { TEMPLATE_REGISTRY } = await import("../src/lib/channels/templates/registry.ts");
const { isMissingColumnError } = await import("../src/lib/orders/delivery-options.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { scrubSentryEvent } = await import("../src/lib/sentry/scrub.ts");
const { PayTrackLink } = await import("../src/components/brand/pay-result.tsx");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-TRACKTOK-${tag}`;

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

function src(path: string) {
  return readFileSync(resolve(root, path), "utf8");
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : /\.tsx?$/.test(entry) ? [full] : [];
  });
}

let fakePhoneSeq = 700;
function fakePhone(): string {
  fakePhoneSeq += 1;
  return `+447700900${String(fakePhoneSeq % 1000).padStart(3, "0")}`;
}

type Shop = { userId: string; email: string; password: string; businessId: string; slug: string };
type Order = { id: string; ref: string; token: string; customerId: string };

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-tracktok-${tag}-${suffix}`.slice(0, 48);
  if (slug === PILOT_SLUG) throw new Error("refusing pilot");
  const email = `zz-tracktok-${tag}-${suffix}@example.com`;
  const password = `ZzTracktok-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const sellerPhone = fakePhone();
  const { data: business, error: bErr } = await admin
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
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
    throw bErr;
  }
  await admin.from("customers").insert({
    business_id: business.id,
    phone_e164: sellerPhone,
    name: `${NAME} seller`,
    preferred_language: "en",
    last_customer_message_at: new Date().toISOString(),
  });
  return {
    userId: created.user.id,
    email,
    password,
    businessId: business.id as string,
    slug: business.slug as string,
  };
}

async function deleteShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  const { data: orders } = await admin.from("orders").select("id").eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
  const { error } = await admin.from("businesses").delete().eq("id", shop.businessId);
  if (error) throw error;
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createOrder(
  shop: Shop,
  status: string,
  extra: Record<string, unknown> = {},
  lang: "en" | "fr" = "en",
): Promise<Order> {
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({
      business_id: shop.businessId,
      phone_e164: fakePhone(),
      name: `${NAME} buyer`,
      preferred_language: lang,
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (cErr) throw cErr;
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: shop.businessId,
      customer_id: customer.id,
      thread_id: randomUUID(),
      channel: "whatsapp",
      status,
      total_pence: 500,
      order_ref: `TF-TT${randomBytes(4).toString("hex").toUpperCase()}`,
      delivery_method: "delivery",
      delivery_fee_pence: 350,
      ...extra,
    })
    .select("id, order_ref, tracking_token")
    .single();
  if (error) throw error;
  return {
    id: order.id as string,
    ref: order.order_ref as string,
    token: order.tracking_token as string,
    customerId: customer.id as string,
  };
}

async function latestOutbound(customerId: string) {
  const { data } = await admin
    .from("messages")
    .select("normalised_text, raw_payload")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const payload = (data?.raw_payload ?? {}) as {
    template?: { key?: string; variables?: Record<string, string> };
  };
  return { text: String(data?.normalised_text ?? ""), template: payload.template };
}

async function statusOf(orderId: string) {
  const { data } = await admin.from("orders").select("status").eq("id", orderId).single();
  return data?.status as string;
}

let server: ReturnType<typeof spawn> | null = null;

async function startServer() {
  server = spawn(process.execPath, [resolve(root, "node_modules/next/dist/bin/next"), "dev", "-p", PORT], {
    cwd: root,
    env: { ...process.env, TWILIO_DRY_RUN: "true", TEMPLATES_ENABLED: "true", RATE_LIMIT_DISABLED: "true" },
    stdio: "ignore",
    windowsHide: true,
  });
  for (let i = 0; i < 90; i += 1) {
    if (await fetch(`${BASE}/login`).then((r) => r.ok || r.status === 307, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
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

function local(url: string) {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
}

async function get(path: string, cookie?: string) {
  const res = await fetch(`${BASE}${path}`, {
    redirect: "manual",
    headers: cookie ? { cookie } : undefined,
    signal: AbortSignal.timeout(CHECK_MS),
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

async function postReturn(ref: string, body: Record<string, unknown>, query = "") {
  const res = await fetch(`${BASE}/api/t/${ref}/return${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CHECK_MS),
  });
  return { status: res.status, body: await res.text() };
}

/** Visible page plus title; drops the framework payload that echoes the request URL. */
function notFoundShape(res: { status: number; headers: Headers; body: string }) {
  const title = res.body.match(/<title>[^<]*<\/title>/)?.[0] ?? "";
  const visible = (res.body.match(/<body[\s\S]*<\/body>/)?.[0] ?? "")
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return JSON.stringify({
    status: res.status,
    type: res.headers.get("content-type"),
    robots: res.headers.get("x-robots-tag"),
    referrer: res.headers.get("referrer-policy"),
    title,
    visible,
  });
}

function assertPrivateHeaders(res: { headers: Headers; body: string }) {
  assert(/noindex/.test(res.headers.get("x-robots-tag") ?? ""), "missing X-Robots-Tag noindex");
  assert(res.headers.get("referrer-policy") === "no-referrer", "missing Referrer-Policy no-referrer");
  assert(/<meta name="robots" content="[^"]*noindex/.test(res.body), "missing robots meta noindex");
}

async function sellerCookie(shop: Shop) {
  const jar = new Map<string, string>();
  const client = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (toSet) => toSet.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const { data, error } = await client.auth.signInWithPassword({ email: shop.email, password: shop.password });
  if (error || !data.session) throw error ?? new Error("no session");
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

const SAMPLE_REF = "TF-ABCD1234";
const SAMPLE_TOKEN = "0123456789abcdef0123456789abcdef";
const WRONG = "f".repeat(32);
const UNKNOWN_REF = `TF-TTNONE${randomBytes(3).toString("hex").toUpperCase()}`;
const NONE = { address: null, hours: null, instructions: null };

const DB_CASES = [
  "new orders get distinct 32-hex tokens",
  "correct token loads tracking page and return slip",
  "missing token, wrong token, unknown ref give identical 404s",
  "another shop's ref with the first order's token fails",
  "return request works only with the right token",
  "noindex and referrer policy on tracking responses",
  "pay success page link contains the token",
  "buyer messages EN and FR carry the stored token",
  "dispatch, collection-ready and collection-reminder use the helper",
  "seller order page shows full tokenised links",
];

async function main() {
  const shops: Shop[] = [];
  try {
    await check("migration is additive with unique index", () => {
      const sql = src(MIGRATION);
      assert(/ADD COLUMN IF NOT EXISTS tracking_token text NOT NULL/.test(sql), "column missing");
      assert(/DEFAULT encode\(extensions\.gen_random_bytes\(16\), 'hex'\)/.test(sql), "default missing");
      assert(/CREATE UNIQUE INDEX IF NOT EXISTS \w+\s+ON public\.orders \(tracking_token\)/.test(sql), "index missing");
      assert(!/\b(DROP|DELETE|TRUNCATE)\b/i.test(sql), "not additive");
    });

    await check("helpers build tokenised links", () => {
      assert(local(trackingUrl(SAMPLE_REF, SAMPLE_TOKEN)) === `/t/${SAMPLE_REF}?k=${SAMPLE_TOKEN}`, "trackingUrl");
      assert(
        local(returnSlipUrl(SAMPLE_REF, SAMPLE_TOKEN)) === `/t/${SAMPLE_REF}/return-slip?k=${SAMPLE_TOKEN}`,
        "returnSlipUrl",
      );
      assert(trackingUrl.length === 2 && returnSlipUrl.length === 2, "token must be required");
    });

    await check("token comparison", () => {
      assert(trackingTokenMatches(SAMPLE_TOKEN, SAMPLE_TOKEN), "match rejected");
      assert(!trackingTokenMatches(SAMPLE_TOKEN, WRONG), "wrong accepted");
      assert(!trackingTokenMatches(SAMPLE_TOKEN, ""), "empty accepted");
      assert(!trackingTokenMatches("", ""), "blank pair accepted");
      assert(/timingSafeEqual/.test(src("src/lib/tracking/token.ts")), "not constant-time");
    });

    await check("no hand-built /t/ links remain in src", () => {
      const offenders = walk(resolve(root, "src"))
        .map((file) => relative(root, file).replace(/\\/g, "/"))
        .filter((file) => file !== "src/lib/storefront/url.ts" && file !== "src/lib/channels/templates/registry.ts")
        .filter((file) => /(?<!api)\/t\/\$\{|(?<!api)\/t\/\{|orderTrackingUrl/.test(src(file)));
      assert(offenders.length === 0, offenders.join(", "));
    });

    await check("template url variables unchanged in count", () => {
      const expected: Record<string, number> = {
        order_dispatched: 4,
        order_delivered: 2,
        return_approved: 2,
        order_delayed: 4,
      };
      for (const [key, count] of Object.entries(expected)) {
        const def = TEMPLATE_REGISTRY.find((t) => t.key === key);
        assert(def?.variables.length === count, `${key} variable count`);
        assert(def.variables.some((v) => v.name === "url"), `${key} has no url`);
      }
      const dispatch = src("src/lib/orders/dispatch-order.ts");
      assert(
        /key: "order_dispatched",\s*variables: \{[^}]*url: trackingUrl\(row\.order_ref, trackingToken\)/.test(dispatch) &&
          /key: "order_delivered",\s*variables: \{[^}]*url: trackingUrl\(row\.order_ref, trackingToken\)/.test(dispatch),
        "dispatch templates",
      );
      assert(/url: slip,/.test(src("src/lib/orders/request-return.ts")), "return template");
      assert(/url: slipUrl,/.test(src("src/lib/orders/request-return.ts")), "decide template");
      assert(/trackingUrl\(\s*order\.order_ref,\s*await loadTrackingToken/.test(src("src/lib/cron/pack-reminders.ts")), "late notice");
    });

    await check("buyer message builders EN and FR include ?k=", () => {
      const link = trackingUrl(SAMPLE_REF, SAMPLE_TOKEN);
      const slip = returnSlipUrl(SAMPLE_REF, SAMPLE_TOKEN);
      const collectBy = new Date(Date.now() + 86_400_000).toISOString();
      for (const lang of ["en", "fr"] as const) {
        const messages = [
          buildDispatchMessage(SAMPLE_REF, SAMPLE_TOKEN, ["1× Mug"], "AB1", "Royal Mail", lang),
          buildDeliverMessage(SAMPLE_REF, SAMPLE_TOKEN, ["1× Mug"], lang),
          collectReadyMessage(lang, SAMPLE_REF, NONE, collectBy, false, link),
          collectionReminderText({ lang, orderRef: SAMPLE_REF, collectBy, url: link }),
          lateNoticeText({ lang, orderRef: SAMPLE_REF, shopName: "Shop", window: "Mon", url: link, offersCancel: false }),
        ];
        for (const m of messages) assert(m.includes(link), `${lang} message lacks link`);
        assert(buyerReturnApprovedMessage(SAMPLE_REF, slip, lang).includes(slip), `${lang} slip lacks link`);
      }
    });

    await check("dispatch, collection-ready and reminder call the helper", () => {
      const dispatch = src("src/lib/orders/dispatch-order.ts");
      assert(/buildDispatchMessage\(\s*row\.order_ref,\s*trackingToken,/.test(dispatch), "dispatch");
      assert(/collectReadyMessage\([\s\S]*?trackingUrl\(row\.order_ref, trackingToken\)/.test(dispatch), "ready");
      assert(/url: trackingUrl\(order\.order_ref, trackingToken\)/.test(src("src/lib/cron/collection-reminders.ts")), "reminder");
    });

    await check("pay success link component carries the token", () => {
      const html = renderToStaticMarkup(createElement(PayTrackLink, { orderRef: SAMPLE_REF, trackingToken: SAMPLE_TOKEN }));
      assert(html.includes(`href="/t/${SAMPLE_REF}?k=${SAMPLE_TOKEN}"`), "pay link");
    });

    await check("return form sends the token", () => {
      assert(/k: trackingToken/.test(src("src/app/t/[orderRef]/request-return-form.tsx")), "form");
    });

    await check("Sentry scrubs the token from URLs", () => {
      const event = scrubSentryEvent({
        type: undefined,
        request: { url: `https://jelillow.com/t/${SAMPLE_REF}?k=${SAMPLE_TOKEN}`, query_string: `k=${SAMPLE_TOKEN}` },
        breadcrumbs: [{ data: { url: `/t/${SAMPLE_REF}?k=${SAMPLE_TOKEN}` } }],
      });
      assert(!JSON.stringify(event).includes(SAMPLE_TOKEN), "token leaked");
    });

    await startServer();

    await check("unknown ref fails closed with noindex and no-referrer", async () => {
      const page = await get(`/t/${UNKNOWN_REF}?k=${WRONG}`);
      assert(page.status === 404, `page ${page.status}`);
      assertPrivateHeaders(page);
      const slip = await get(`/t/${UNKNOWN_REF}/return-slip?k=${WRONG}`);
      assert(slip.status === 404, `slip ${slip.status}`);
      assertPrivateHeaders(slip);
      const api = await postReturn(UNKNOWN_REF, { reason: "damaged_faulty", k: WRONG });
      assert(api.status === 404, `api ${api.status}`);
      const bare = await get(`/t/${UNKNOWN_REF}X`);
      assert(notFoundShape(bare) === notFoundShape(page), "404 shape depends on the request URL");
    });

    const { error: colErr } = await admin.from("orders").select("tracking_token").limit(1);
    if (colErr && !isMissingColumnError(colErr.message, "tracking_token")) throw colErr;
    if (colErr) {
      for (const name of DB_CASES) skip(name, "tracking_token migration not applied");
      return;
    }

    const a = await createShop("a");
    shops.push(a);
    const b = await createShop("b");
    shops.push(b);

    const sessionId = `cs_test_zz_${tag}`;
    const delivered = await createOrder(a, "DELIVERED", {
      delivered_at: new Date().toISOString(),
      stripe_checkout_session_id: sessionId,
    });
    const approved = await createOrder(a, "RETURN_APPROVED");
    const other = await createOrder(b, "RETURN_APPROVED");
    const otherDelivered = await createOrder(b, "DELIVERED", { delivered_at: new Date().toISOString() });

    await check(DB_CASES[0], async () => {
      const tokens = [delivered, approved, other, otherDelivered].map((o) => o.token);
      assert(tokens.every((t) => /^[0-9a-f]{32}$/.test(t)), "bad token format");
      assert(new Set(tokens).size === tokens.length, "duplicate token");
      assert((await loadTrackingToken(admin, delivered.id)) === delivered.token, "loader mismatch");
    });

    await check(DB_CASES[1], async () => {
      const page = await get(local(trackingUrl(delivered.ref, delivered.token)));
      assert(page.status === 200 && page.body.includes(delivered.ref), `page ${page.status}`);
      const slip = await get(local(returnSlipUrl(approved.ref, approved.token)));
      assert(slip.status === 200 && slip.body.includes("return-slip-sheet"), `slip ${slip.status}`);
      assert(slip.body.includes(`/t/${approved.ref}?k=${approved.token}`), "back link lacks token");
      const approvedPage = await get(local(trackingUrl(approved.ref, approved.token)));
      assert(approvedPage.body.includes(`/t/${approved.ref}/return-slip?k=${approved.token}`), "slip link lacks token");
    });

    await check(DB_CASES[2], async () => {
      for (const suffix of ["", "/return-slip"]) {
        const shapes = [
          await get(`/t/${approved.ref}${suffix}`),
          await get(`/t/${approved.ref}${suffix}?k=${WRONG}`),
          await get(`/t/${UNKNOWN_REF}${suffix}?k=${WRONG}`),
        ];
        assert(shapes.every((s) => s.status === 404), `status ${shapes.map((s) => s.status)}`);
        const [first, ...rest] = shapes.map(notFoundShape);
        assert(rest.every((s) => s === first), `404 bodies differ for ${suffix || "page"}`);
      }
      const apis = [
        await postReturn(delivered.ref, { reason: "damaged_faulty" }),
        await postReturn(delivered.ref, { reason: "damaged_faulty", k: WRONG }),
        await postReturn(UNKNOWN_REF, { reason: "damaged_faulty", k: WRONG }),
        await postReturn(delivered.ref, {}),
      ];
      assert(apis.every((r) => r.status === 404 && r.body === apis[0].body), "api 404s differ");
    });

    await check(DB_CASES[3], async () => {
      assert((await get(local(trackingUrl(other.ref, delivered.token)))).status === 404, "page");
      assert((await get(local(returnSlipUrl(other.ref, delivered.token)))).status === 404, "slip");
      const api = await postReturn(otherDelivered.ref, { reason: "damaged_faulty", k: delivered.token });
      assert(api.status === 404, `api ${api.status}`);
      assert((await statusOf(otherDelivered.id)) === "DELIVERED", "other order changed");
    });

    await check(DB_CASES[5], async () => {
      assertPrivateHeaders(await get(local(trackingUrl(delivered.ref, delivered.token))));
      assertPrivateHeaders(await get(local(returnSlipUrl(approved.ref, approved.token))));
    });

    await check(DB_CASES[6], async () => {
      const res = await get(`/pay/success?session_id=${sessionId}`);
      assert(res.status === 200, `status ${res.status}`);
      assert(res.body.includes(`href="/t/${delivered.ref}?k=${delivered.token}"`), "pay link lacks token");
    });

    await check(DB_CASES[9], async () => {
      const res = await get(`/dashboard/orders/${approved.id}`, await sellerCookie(a));
      assert(res.status === 200, `status ${res.status}`);
      assert(res.body.includes(`/t/${approved.ref}?k=${approved.token}`), "tracking link");
      assert(res.body.includes(`/t/${approved.ref}/return-slip?k=${approved.token}`), "slip link");
    });

    await check(DB_CASES[4], async () => {
      assert((await statusOf(delivered.id)) === "DELIVERED", "rejected requests changed the order");
      const ok = await postReturn(delivered.ref, { reason: "damaged_faulty", k: delivered.token });
      assert(ok.status === 200, `body token ${ok.status}`);
      assert((await statusOf(delivered.id)) === "RETURN_REQUESTED", "status not updated");
      const viaQuery = await postReturn(otherDelivered.ref, { reason: "damaged_faulty" }, `?k=${otherDelivered.token}`);
      assert(viaQuery.status === 200, `query token ${viaQuery.status}`);
      await decideReturn(admin, delivered.id, "approve");
      const msg = await latestOutbound(delivered.customerId);
      const slip = returnSlipUrl(delivered.ref, delivered.token);
      assert(msg.text.includes(slip) && msg.template?.variables?.url === slip, "approval message");
    });

    await check(DB_CASES[7], async () => {
      for (const lang of ["en", "fr"] as const) {
        const order = await createOrder(a, "AWAITING_PAYMENT", {}, lang);
        const link = trackingUrl(order.ref, order.token);
        await fulfilPaidOrder(admin, order.id);
        const paid = await latestOutbound(order.customerId);
        assert(paid.text.includes(link), `${lang} payment message`);
        assert(paid.text.includes(lang === "fr" ? "Suivez votre commande" : "Track your order"), `${lang} language`);
        await dispatchOrder(admin, order.id, { trackingNumber: "ZZ123", carrier: "Royal Mail" });
        const sent = await latestOutbound(order.customerId);
        assert(sent.text.includes(link) && sent.template?.variables?.url === link, `${lang} dispatch`);
        await deliverOrder(admin, order.id);
        const done = await latestOutbound(order.customerId);
        assert(done.text.includes(link) && done.template?.variables?.url === link, `${lang} delivered`);
      }
    });

    await check(DB_CASES[8], async () => {
      const ship = await createOrder(b, "PAID");
      await dispatchOrder(admin, ship.id, { trackingNumber: "ZZ456", carrier: "Royal Mail" });
      assert((await latestOutbound(ship.customerId)).text.includes(trackingUrl(ship.ref, ship.token)), "dispatch");

      const collect = await createOrder(b, "PAID", { delivery_method: "collect", delivery_fee_pence: 0 });
      const link = trackingUrl(collect.ref, collect.token);
      await markReadyForCollection(admin, collect.id);
      assert((await latestOutbound(collect.customerId)).text.includes(link), "collection-ready");

      await admin
        .from("orders")
        .update({ collect_by: new Date(Date.now() + 86_400_000).toISOString() })
        .eq("id", collect.id);
      const run = await runCollectionReminders(admin, { businessIds: [b.businessId] });
      assert(run.remindersSent === 1, `remindersSent ${run.remindersSent}`);
      const reminder = await latestOutbound(collect.customerId);
      assert(
        ["order_collection_reminder", "order_collection_reminder_link"].includes(reminder.template?.key ?? "") &&
          reminder.text.includes(link),
        "reminder",
      );
    });
  } catch (err) {
    results.push(false);
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    stopServer();
    for (const shop of shops) await deleteShop(shop);
    const { data: leftover } = await admin.from("businesses").select("slug").like("slug", `zz-test-tracktok-${tag}%`);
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
