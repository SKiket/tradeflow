/**
 * Step 36 — inbox and customers lists stay correct past the 1000-row cap.
 * Throwaway ZZ-TEST-LISTP-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Calls page-data functions directly.
 *
 *   npx --yes tsx scripts/verify-list-pagination.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { loadCustomersPageData } from "../src/lib/customers/list-page.ts";
import { listInboxThreadsPage } from "../src/lib/inbox/list-threads.ts";
import { parseListPage } from "../src/lib/pagination.ts";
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
const NAME = `ZZ-TEST-LISTP-${tag}`;
const started = Date.now();
const UK_DISPATCH = {
  dispatch_address_line1: "27 Old Gloucester Street",
  dispatch_city: "London",
  dispatch_postcode: "WC1N 3AX",
};

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];
const skipped: string[] = [];
let phoneSeq = 0;

type HeartbeatRow = Record<string, unknown>;

async function snapshotHeartbeats(): Promise<HeartbeatRow[]> {
  const { data, error } = await admin
    .from("cron_heartbeats")
    .select("*")
    .order("job_name");
  if (error) throw error;
  return (data ?? []) as HeartbeatRow[];
}

function heartbeatsMatch(before: HeartbeatRow[], after: HeartbeatRow[]): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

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

function fakePhone(): string {
  phoneSeq += 1;
  const n = (Date.now() % 1000) * 1000 + phoneSeq;
  return `+4477009${String(n % 100000).padStart(5, "0")}`;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-listp-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-listp-${tag}-${suffix}@example.com`;
  const password = `ZzListP-${tag}!aA1`;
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
      seller_whatsapp_phone_e164: fakePhone(),
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      dispatch_days: [1, 2, 3, 4, 5],
      dispatch_cutoff_hour: 15,
      dispatch_handling_days: 0,
      ...UK_DISPATCH,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return {
    userId,
    email,
    password,
    businessId: business.id as string,
  };
}

async function deleteShop(shop: Shop) {
  await admin
    .from("order_status_history")
    .delete()
    .eq("business_id", shop.businessId);
  await admin.from("orders").delete().eq("business_id", shop.businessId);
  await admin.from("messages").delete().eq("business_id", shop.businessId);
  await admin.from("customers").delete().eq("business_id", shop.businessId);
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

async function insertChunks(
  table: string,
  rows: Record<string, unknown>[],
  size = 200,
) {
  for (let i = 0; i < rows.length; i += size) {
    const { error } = await admin.from(table).insert(rows.slice(i, i + size));
    if (error) throw error;
  }
}

function newestFirst(times: string[]): boolean {
  for (let i = 1; i < times.length; i += 1) {
    if (times[i - 1]! < times[i]!) return false;
  }
  return true;
}

async function main() {
  const heartbeatsBefore = await snapshotHeartbeats();
  const shops: Shop[] = [];
  let exitCode = 0;

  check("parseListPage abc falls back to 1", parseListPage("abc") === 1);
  check("parseListPage 0 falls back to 1", parseListPage("0") === 1);
  check("parseListPage -1 falls back to 1", parseListPage("-1") === 1);

  try {
    const shopA = await createShop("a");
    const shopB = await createShop("b");
    shops.push(shopA, shopB);
    if (shopA.businessId === shopB.businessId) {
      throw new Error("shops collided");
    }

    const customerIds = Array.from({ length: 130 }, () => randomUUID());
    await insertChunks(
      "customers",
      customerIds.map((id, i) => ({
        id,
        business_id: shopA.businessId,
        phone_e164: fakePhone(),
        name: `${NAME} buyer ${i + 1}`,
        preferred_language: "en",
      })),
    );

    const now = Date.now();
    const threadIds = Array.from({ length: 75 }, () => randomUUID());
    await insertChunks(
      "messages",
      threadIds.map((threadId, i) => ({
        id: randomUUID(),
        business_id: shopA.businessId,
        customer_id: customerIds[i],
        channel: "whatsapp",
        direction: "inbound",
        normalised_text: `${NAME} thread ${i + 1}`,
        raw_payload: { Body: `${NAME} thread ${i + 1}` },
        thread_id: threadId,
        created_at: new Date(now - i * 1000).toISOString(),
      })),
    );

    await insertChunks(
      "orders",
      customerIds.map((customerId, i) => ({
        id: randomUUID(),
        business_id: shopA.businessId,
        customer_id: customerId,
        order_ref: `TF-LP${tag.replace(/-/g, "").slice(0, 6)}${String(i).padStart(4, "0")}`,
        status: "PAID",
        total_pence: 1500,
        refunded_amount_pence: 0,
        channel: "storefront",
        created_at: new Date(now - i * 1000).toISOString(),
      })),
    );

    const sellerA = await signIn(shopA);
    const sellerB = await signIn(shopB);

    const inbox1 = await listInboxThreadsPage(sellerA, shopA.businessId, "1");
    const inbox2 = await listInboxThreadsPage(sellerA, shopA.businessId, "2");
    const inbox3 = await listInboxThreadsPage(sellerA, shopA.businessId, "3");
    const inboxIds = [
      ...inbox1.threads,
      ...inbox2.threads,
      ...inbox3.threads,
    ].map((row) => row.threadId);
    check(
      "inbox page 1 has 30 conversations",
      inbox1.threads.length === 30 && inbox1.total === 75,
      `len=${inbox1.threads.length} total=${inbox1.total}`,
    );
    check(
      "inbox page 2 has 30 conversations",
      inbox2.threads.length === 30 && inbox2.total === 75,
      `len=${inbox2.threads.length} total=${inbox2.total}`,
    );
    check(
      "inbox page 3 has 15 conversations",
      inbox3.threads.length === 15 && inbox3.total === 75,
      `len=${inbox3.threads.length} total=${inbox3.total}`,
    );
    check(
      "inbox threads are unique across pages",
      new Set(inboxIds).size === 75 && inboxIds.length === 75,
      `unique=${new Set(inboxIds).size}`,
    );
    check(
      "inbox order is newest first",
      newestFirst(inbox1.threads.map((row) => row.lastMessageAt)) &&
        newestFirst(inbox2.threads.map((row) => row.lastMessageAt)) &&
        newestFirst(inbox3.threads.map((row) => row.lastMessageAt)) &&
        inbox1.threads[0]?.threadId === threadIds[0] &&
        inbox3.threads.at(-1)?.threadId === threadIds[74],
      `first=${inbox1.threads[0]?.threadId} last=${inbox3.threads.at(-1)?.threadId}`,
    );

    const customers1 = await loadCustomersPageData(sellerA, shopA.businessId, {
      page: "1",
    });
    const customers3 = await loadCustomersPageData(sellerA, shopA.businessId, {
      page: "3",
    });
    check(
      "customers page 1 has 50 rows",
      !customers1.error &&
        customers1.pageRows.length === 50 &&
        customers1.totalCustomers === 130,
      `len=${customers1.pageRows.length} total=${customers1.totalCustomers} err=${customers1.error}`,
    );
    check(
      "customers page 3 has 30 rows",
      !customers3.error &&
        customers3.pageRows.length === 30 &&
        customers3.totalCustomers === 130,
      `len=${customers3.pageRows.length} total=${customers3.totalCustomers}`,
    );
    check(
      "customer totals and segments use all 130",
      customers1.totalCustomers === 130 &&
        customers1.segmentCounts.all === 130 &&
        customers1.segmentCounts.new === 130 &&
        customers1.totalOrderCount === 130 &&
        customers1.topCustomers.length === 130 &&
        customers3.segmentCounts.all === 130 &&
        customers3.totalOrderCount === 130,
      JSON.stringify({
        total: customers1.totalCustomers,
        segments: customers1.segmentCounts,
        orders: customers1.totalOrderCount,
        top: customers1.topCustomers.length,
      }),
    );

    const inboxFar = await listInboxThreadsPage(
      sellerA,
      shopA.businessId,
      "999",
    );
    const customersFar = await loadCustomersPageData(
      sellerA,
      shopA.businessId,
      { page: "999" },
    );
    check(
      "out-of-range inbox page does not crash",
      inboxFar.page === 3 && inboxFar.threads.length === 15,
      `page=${inboxFar.page} len=${inboxFar.threads.length}`,
    );
    check(
      "out-of-range customers page does not crash",
      customersFar.page === 3 && customersFar.pageRows.length === 30,
      `page=${customersFar.page} len=${customersFar.pageRows.length}`,
    );

    for (const raw of ["abc", "0", "-1"]) {
      const inboxBad = await listInboxThreadsPage(
        sellerA,
        shopA.businessId,
        raw,
      );
      const customersBad = await loadCustomersPageData(
        sellerA,
        shopA.businessId,
        { page: raw },
      );
      check(
        `invalid page ${raw} falls back to page 1`,
        inboxBad.page === 1 &&
          inboxBad.threads.length === 30 &&
          customersBad.page === 1 &&
          customersBad.pageRows.length === 50,
        `inbox=${inboxBad.page}/${inboxBad.threads.length} customers=${customersBad.page}/${customersBad.pageRows.length}`,
      );
    }

    const otherInbox = await listInboxThreadsPage(
      sellerB,
      shopB.businessId,
      "1",
    );
    const otherCustomers = await loadCustomersPageData(
      sellerB,
      shopB.businessId,
      { page: "1" },
    );
    const leakedInbox = await listInboxThreadsPage(
      sellerB,
      shopA.businessId,
      "1",
    );
    const leakedCustomers = await loadCustomersPageData(
      sellerB,
      shopA.businessId,
      { page: "1" },
    );
    check(
      "other shop seller sees none of these rows",
      otherInbox.total === 0 &&
        otherCustomers.totalCustomers === 0 &&
        leakedInbox.total === 0 &&
        leakedCustomers.totalCustomers === 0,
      JSON.stringify({
        otherInbox: otherInbox.total,
        otherCustomers: otherCustomers.totalCustomers,
        leakedInbox: leakedInbox.total,
        leakedCustomers: leakedCustomers.totalCustomers,
      }),
    );

    await insertChunks(
      "orders",
      Array.from({ length: 1100 }, (_, i) => ({
        id: randomUUID(),
        business_id: shopA.businessId,
        customer_id: customerIds[i % customerIds.length],
        order_ref: `TF-LQ${tag.replace(/-/g, "").slice(0, 6)}${String(i).padStart(4, "0")}`,
        status: "PAID",
        total_pence: 1500,
        refunded_amount_pence: 0,
        channel: "storefront",
        created_at: new Date(now - (200 + i) * 1000).toISOString(),
      })),
      250,
    );

    const afterCap = await loadCustomersPageData(sellerA, shopA.businessId, {
      page: "1",
    });
    check(
      "customer totals count all 1100 extra orders past the 1000-row cap",
      !afterCap.error &&
        afterCap.totalCustomers === 130 &&
        afterCap.totalOrderCount === 1230 &&
        afterCap.segmentCounts.repeat === 130,
      JSON.stringify({
        customers: afterCap.totalCustomers,
        orders: afterCap.totalOrderCount,
        segments: afterCap.segmentCounts,
        error: afterCap.error,
      }),
    );
  } catch (err) {
    console.error("verify-list-pagination crashed:", err);
    exitCode = 1;
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  const leftover = await admin
    .from("businesses")
    .select("id, slug")
    .like("slug", `zz-test-listp-${tag}%`);
  check(
    "throwaway shops deleted",
    (leftover.data ?? []).length === 0,
    JSON.stringify(leftover.data ?? leftover.error),
  );

  const heartbeatsAfter = await snapshotHeartbeats().catch(() => null);
  check(
    "cron_heartbeats rows left unchanged",
    Boolean(heartbeatsAfter) &&
      heartbeatsMatch(heartbeatsBefore, heartbeatsAfter ?? []),
    heartbeatsAfter
      ? heartbeatsMatch(heartbeatsBefore, heartbeatsAfter)
        ? "matched"
        : "changed"
      : "could not re-read heartbeats",
  );

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\nAssertions: ${passed} passed, ${failed} failed, ${skipped.length} skipped (${results.length} total)`,
  );
  if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
  console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  if (failed > 0) exitCode = 1;
  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
