/**
 * Step 60 — CSV export, marketing consent, 2-year anonymisation.
 * Throwaway ZZ-TEST-HARD-* only. Never writes herbal-tisane-shop.
 *
 *   npx --yes tsx scripts/verify-hardening.mts
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  createAdmin,
  createMappedThrowawayShop,
  deleteTestBusiness,
  phoneFromRunId,
} from "./lib/verify-harness.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    let v = t.slice(eq + 1);
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    env[t.slice(0, eq)] = v;
  }
  return env;
}

for (const [k, v] of Object.entries(loadEnv())) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";

const {
  buildCustomersCsv,
  customerExportFilename,
  customerMatchesSearch,
  escapeCustomerCsvField,
  formatGbpFromPence,
} = await import("../src/lib/customers/csv-export.ts");
const {
  marketingConsentAction,
  marketingConsentLabel,
  recordMarketingOptIn,
  recordMarketingOptOut,
} = await import("../src/lib/customers/consent.ts");
const { loadCustomersCsv } = await import("../src/lib/customers/export-load.ts");
const { eraseCustomer } = await import("../src/lib/privacy/erase-customer.ts");
const { runCustomerAnonymise } = await import(
  "../src/lib/cron/customer-anonymise.ts"
);
const { ensureDefaultProvider } = await import(
  "../src/lib/bookings/default-provider.ts"
);
const { touchCustomerLastActivity } = await import(
  "../src/lib/customers/last-activity.ts"
);

const admin = createAdmin();
const anon = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const results: boolean[] = [];
let skipped = 0;
let phoneSeq = 0;
const usedPhones = new Set<string>();

function fakePhone() {
  for (let i = 0; i < 50; i += 1) {
    phoneSeq += 1;
    const phone = phoneFromRunId(`hard-${tag}-${phoneSeq}`, phoneSeq);
    if (!usedPhones.has(phone) && /^\+4477009\d{5}$/.test(phone)) {
      usedPhones.add(phone);
      return phone;
    }
  }
  throw new Error("could not allocate a fake phone");
}

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`exceeded ${CHECK_MS}ms`)),
          CHECK_MS,
        );
      }),
    ]);
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    console.error(
      `FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function skip(name: string, reason: string) {
  skipped += 1;
  console.log(`SKIP  ${name} — ${reason}`);
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  client: SupabaseClient;
};

const shops: Shop[] = [];

function hex8() {
  return randomBytes(4).toString("hex").toUpperCase();
}

async function createShop(suffix: string): Promise<Shop> {
  const created = await createMappedThrowawayShop(admin, {
    prefix: `zz-test-hard-${suffix}`,
    tag,
    borrowConnect: false,
    extra: { name: `ZZ-TEST-HARD-${tag}-${suffix}` },
  });
  if (created.business.slug === PILOT_SLUG) throw new Error("refusing pilot");
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error: sErr } = await client.auth.signInWithPassword({
    email: created.email,
    password: created.password,
  });
  if (sErr) throw sErr;
  const shop = {
    userId: created.userId as string,
    email: created.email as string,
    password: created.password as string,
    businessId: created.business.id as string,
    slug: created.business.slug as string,
    client,
  };
  shops.push(shop);
  return shop;
}

async function cleanupShop(shop: Shop) {
  if (shop.slug === PILOT_SLUG) throw new Error("refusing pilot");
  await admin.from("bookings").delete().eq("business_id", shop.businessId);
  const { data: quotes } = await admin
    .from("quotes")
    .select("id")
    .eq("business_id", shop.businessId);
  for (const row of quotes ?? []) {
    await admin.from("quote_lines").delete().eq("quote_id", row.id);
  }
  await admin.from("quotes").delete().eq("business_id", shop.businessId);
  await admin.from("time_off").delete().eq("business_id", shop.businessId);
  await admin.from("opening_hours").delete().eq("business_id", shop.businessId);
  await admin.from("services").delete().eq("business_id", shop.businessId);
  await admin.from("providers").delete().eq("business_id", shop.businessId);
  await deleteTestBusiness(admin, shop.businessId, { ownerUserId: shop.userId });
}

async function insertCustomer(
  shop: Shop,
  fields: Record<string, unknown>,
): Promise<{ id: string; phone: string }> {
  const phone = (fields.phone_e164 as string | undefined) ?? fakePhone();
  usedPhones.add(phone);
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: shop.businessId,
      phone_e164: phone,
      name: "Buyer",
      preferred_language: "en",
      ...fields,
    })
    .select("id, phone_e164")
    .single();
  if (error || !data) throw new Error(error?.message ?? "customer insert");
  return { id: data.id as string, phone: data.phone_e164 as string };
}

function yearsAgoIso(years: number): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString();
}

function activityAt(row: {
  last_activity_at?: string | null;
  created_at?: string | null;
}): string {
  return (row.last_activity_at || row.created_at || "") as string;
}

async function loadLiveCustomers(): Promise<
  Array<{
    id: string;
    business_id: string;
    last_activity_at: string | null;
    created_at: string;
    anonymised_at: string | null;
    deleted_at: string | null;
  }>
> {
  const rows: Array<{
    id: string;
    business_id: string;
    last_activity_at: string | null;
    created_at: string;
    anonymised_at: string | null;
    deleted_at: string | null;
  }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from("customers")
      .select(
        "id, business_id, last_activity_at, created_at, anonymised_at, deleted_at",
      )
      .is("anonymised_at", null)
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...(page as typeof rows));
    if (page.length < 1000) break;
  }
  return rows;
}

async function herbalSnapshot() {
  const { data: biz } = await admin
    .from("businesses")
    .select("id, slug, name, updated_at")
    .eq("slug", PILOT_SLUG)
    .maybeSingle();
  if (!biz) return { missing: true as const };
  const { count: customers } = await admin
    .from("customers")
    .select("id", { count: "exact", head: true })
    .eq("business_id", biz.id);
  const { count: orders } = await admin
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("business_id", biz.id);
  return {
    missing: false as const,
    id: biz.id as string,
    updated_at: biz.updated_at as string,
    customers: customers ?? 0,
    orders: orders ?? 0,
  };
}

await check("CSV injection prefixes, quotes, commas, newlines, accents, GBP", () => {
  assert(escapeCustomerCsvField("=1+1") === "'=1+1", "equals");
  assert(escapeCustomerCsvField("+44123") === "'+44123", "plus");
  assert(escapeCustomerCsvField("-12") === "'-12", "minus");
  assert(escapeCustomerCsvField("@shop") === "'@shop", "at");
  assert(escapeCustomerCsvField("\tTAB") === "'\tTAB", "tab");
  assert(escapeCustomerCsvField("\rCR") === `"'\rCR"`, "cr");
  assert(escapeCustomerCsvField('Ann "Bee"') === '"Ann ""Bee"""', "quotes");
  assert(escapeCustomerCsvField("a,b") === '"a,b"', "comma");
  assert(escapeCustomerCsvField("line\nbreak") === '"line\nbreak"', "newline");
  assert(escapeCustomerCsvField("Élodie Martin") === "Élodie Martin", "accents");
  assert(formatGbpFromPence(1250) === "12.50", "gbp");
  assert(formatGbpFromPence(449) === "4.49", "gbp 449");
  const csv = buildCustomersCsv([
    {
      name: "Élodie Martin",
      phone: "+447700900001",
      orders: 1,
      totalSpentPence: 1250,
      lastOrderDate: "2026-01-02T00:00:00.000Z",
      marketingOptIn: true,
      optInDate: "2026-01-03T00:00:00.000Z",
      consentSource: "seller_manual",
      tags: ["thé"],
    },
    {
      name: "=HYPERLINK",
      phone: "+447700900002",
      orders: 0,
      totalSpentPence: 0,
      lastOrderDate: null,
      marketingOptIn: false,
      optInDate: null,
      consentSource: null,
      tags: [],
    },
    {
      name: "Gone",
      phone: "anon:abc",
      orders: 0,
      totalSpentPence: 0,
      lastOrderDate: null,
      marketingOptIn: false,
      optInDate: null,
      consentSource: null,
      tags: [],
      anonymisedAt: "2026-01-01T00:00:00.000Z",
    },
  ]);
  assert(csv.startsWith("\uFEFF"), "bom");
  assert(csv.includes("Élodie Martin"), "accents in csv");
  assert(csv.includes("thé"), "accent tag");
  assert(csv.includes("'=HYPERLINK"), "injection in csv");
  assert(csv.includes("'+447700900001"), "phone injection prefix");
  assert(csv.includes("12.50"), "spent");
  assert(!csv.includes("Gone") && !csv.includes("anon:abc"), "anonymised excluded");
  assert(!csv.includes("customer_id") && !csv.includes("business_id"), "no ids");
  assert(
    customerExportFilename(new Date("2026-12-31T12:00:00.000Z")) ===
      "jelillow-customers-2026-12-31.csv",
    "filename",
  );
  assert(
    customerMatchesSearch(
      { name: "Élodie", phone: "+447700900001", tags: ["vip"] },
      "élo",
    ),
    "search accent",
  );
});

await check("consent labels and WhatsApp words", () => {
  assert(
    marketingConsentLabel({
      broadcast_opt_in: true,
      marketing_opted_in_at: "2026-03-04T10:00:00.000Z",
      marketing_consent_source: "storefront_checkout",
      marketing_opted_out_at: null,
    }).startsWith("Marketing: opted in on "),
    "opted in label",
  );
  assert(
    marketingConsentLabel({
      broadcast_opt_in: true,
      marketing_opted_in_at: "2026-03-04T10:00:00.000Z",
      marketing_consent_source: "storefront_checkout",
      marketing_opted_out_at: null,
    }).includes("via storefront checkout"),
    "source in label",
  );
  assert(
    marketingConsentLabel({
      broadcast_opt_in: false,
      marketing_opted_in_at: "2026-03-04T10:00:00.000Z",
      marketing_consent_source: "storefront_checkout",
      marketing_opted_out_at: "2026-04-01T10:00:00.000Z",
    }).startsWith("Opted out on "),
    "opted out label",
  );
  assert(
    marketingConsentLabel({
      broadcast_opt_in: true,
      marketing_opted_in_at: null,
      marketing_consent_source: "legacy",
      marketing_opted_out_at: null,
    }) === "Opted in before we recorded consent (legacy)",
    "legacy label",
  );
  assert(marketingConsentAction("START") === "in", "start");
  assert(marketingConsentAction("STOP") === "out", "stop");
  assert(marketingConsentAction("hello") === null, "other");
});

let shopA: Shop | null = null;
let shopB: Shop | null = null;
const herbalBefore = await herbalSnapshot();

try {
  shopA = await createShop("a");
  shopB = await createShop("b");

  await check("each opt-in flip sets timestamp and source; opt-out wins", async () => {
    const sources = [
      "storefront_checkout",
      "booking",
      "whatsapp_reply",
      "seller_manual",
      "import",
    ] as const;
    for (const source of sources) {
      const { id } = await insertCustomer(shopA!, {
        name: `Flip ${source}`,
        broadcast_opt_in: false,
      });
      const on = await recordMarketingOptIn(admin, id, source);
      assert(on.ok, on.ok ? "" : on.error);
      const { data: afterOn } = await admin
        .from("customers")
        .select(
          "broadcast_opt_in, marketing_opted_in_at, marketing_consent_source, marketing_opted_out_at",
        )
        .eq("id", id)
        .single();
      assert(afterOn?.broadcast_opt_in === true, `${source} on`);
      assert(afterOn?.marketing_opted_in_at, `${source} opted_in_at`);
      assert(afterOn?.marketing_consent_source === source, `${source} source`);
      assert(afterOn?.marketing_opted_out_at == null, `${source} cleared out`);
      const kept = afterOn!.marketing_opted_in_at as string;
      const off = await recordMarketingOptOut(admin, id);
      assert(off.ok, off.ok ? "" : off.error);
      const { data: afterOff } = await admin
        .from("customers")
        .select(
          "broadcast_opt_in, marketing_opted_in_at, marketing_opted_out_at",
        )
        .eq("id", id)
        .single();
      assert(afterOff?.broadcast_opt_in === false, `${source} off`);
      assert(afterOff?.marketing_opted_in_at === kept, `${source} keeps in stamp`);
      assert(afterOff?.marketing_opted_out_at, `${source} opted_out_at`);
      await touchCustomerLastActivity(admin, id);
      const { data: stillOut } = await admin
        .from("customers")
        .select("broadcast_opt_in, marketing_opted_out_at")
        .eq("id", id)
        .single();
      assert(stillOut?.broadcast_opt_in === false, "activity does not re-opt-in");
      assert(stillOut?.marketing_opted_out_at, "opt-out stamp stays");
      const again = await recordMarketingOptIn(admin, id, source);
      assert(again.ok, again.ok ? "" : again.error);
      const { data: reOn } = await admin
        .from("customers")
        .select("broadcast_opt_in, marketing_opted_out_at")
        .eq("id", id)
        .single();
      assert(reOn?.broadcast_opt_in === true, "explicit opt-in");
      assert(reOn?.marketing_opted_out_at == null, "explicit opt-in clears out");
    }
  });

  await check("CSV export respects filters, shop scope, anonymised exclusion", async () => {
    const keep = await insertCustomer(shopA!, {
      name: "Filter Keep",
      tags: ["vip"],
      broadcast_opt_in: true,
      marketing_consent_source: "legacy",
    });
    const drop = await insertCustomer(shopA!, {
      name: "Filter Drop",
      tags: ["other"],
    });
    const anonCust = await insertCustomer(shopA!, { name: "Anon Me" });
    const { error: anonErr } = await admin.rpc("anonymise_customer", {
      p_customer_id: anonCust.id,
      p_name: "Former customer",
    });
    if (anonErr) throw new Error(anonErr.message);
    await insertCustomer(shopB!, { name: "Other Shop Buyer" });
    const { error: orderErr } = await admin.from("orders").insert({
      business_id: shopA!.businessId,
      customer_id: keep.id,
      order_ref: `TF-${hex8()}`,
      status: "PAID",
      total_pence: 1250,
      refunded_amount_pence: 0,
      channel: "storefront",
    });
    if (orderErr) throw new Error(orderErr.message);

    const all = await loadCustomersCsv(shopA!.client, shopA!.businessId, {});
    assert(!("error" in all), "error" in all ? all.error : "");
    if ("error" in all) return;
    assert(all.csv.startsWith("\uFEFF"), "export bom");
    assert(all.csv.includes("Filter Keep"), "unfiltered includes keep");
    assert(all.csv.includes("Filter Drop"), "unfiltered includes drop");
    assert(!all.csv.includes("Other Shop Buyer"), "other shop excluded");
    assert(
      !all.csv.includes("Former customer") && !all.csv.includes("Anon Me"),
      "anonymised excluded",
    );
    assert(all.csv.includes("12.50"), "gbp in export");
    assert(!all.csv.includes(keep.id) && !all.csv.includes(drop.id), "no internal ids");
    assert(
      all.csv.includes("name,phone,orders,total spent,last order date,marketing opt-in,opt-in date,consent source,tags"),
      "headers",
    );

    const searched = await loadCustomersCsv(shopA!.client, shopA!.businessId, {
      q: "Filter Keep",
    });
    assert(!("error" in searched), "error" in searched ? searched.error : "");
    if ("error" in searched) return;
    assert(searched.csv.includes("Filter Keep"), "search keep");
    assert(!searched.csv.includes("Filter Drop"), "search drops other");

    const segmented = await loadCustomersCsv(shopA!.client, shopA!.businessId, {
      segment: "new",
    });
    assert(!("error" in segmented), "error" in segmented ? segmented.error : "");
    if ("error" in segmented) return;
    assert(segmented.csv.includes("Filter Keep"), "segment new keep");
    assert(!segmented.csv.includes("Filter Drop"), "segment new drops zero-order");

    const otherExport = await loadCustomersCsv(shopB!.client, shopB!.businessId, {});
    assert(!("error" in otherExport), "error" in otherExport ? otherExport.error : "");
    if ("error" in otherExport) return;
    assert(otherExport.csv.includes("Other Shop Buyer"), "shop b sees own");
    assert(!otherExport.csv.includes("Filter Keep"), "shop b cannot see shop a");
  });

  await check(
    "anonymise inactive; recent and recent-booking stay; second run 0",
    async () => {
      const oldAt = yearsAgoIso(3);
      const recentAt = new Date().toISOString();
      const throwawayIds = new Set(shops.map((s) => s.businessId));

      const stale = await insertCustomer(shopA!, {
        name: "Stale Buyer",
        notes: "keep private",
        tags: ["old"],
        broadcast_opt_in: true,
        last_activity_at: oldAt,
        created_at: oldAt,
      });
      const recent = await insertCustomer(shopA!, {
        name: "Recent Buyer",
        last_activity_at: recentAt,
      });
      const mixed = await insertCustomer(shopA!, {
        name: "Mixed Buyer",
        last_activity_at: oldAt,
        created_at: oldAt,
      });

      const { data: order, error: orderErr } = await admin
        .from("orders")
        .insert({
          business_id: shopA!.businessId,
          customer_id: stale.id,
          order_ref: `TF-${hex8()}`,
          status: "DELIVERED",
          total_pence: 2200,
          refunded_amount_pence: 0,
          channel: "storefront",
          notes: "order note",
          stripe_payment_intent_id: "pi_test_hardening",
          created_at: oldAt,
        })
        .select(
          "id, total_pence, notes, status, refunded_amount_pence, stripe_payment_intent_id",
        )
        .single();
      if (orderErr || !order) throw new Error(orderErr?.message ?? "stale order");

      const provider = await ensureDefaultProvider(admin, shopA!.businessId);
      assert(!("error" in provider), "error" in provider ? provider.error : "");
      if ("error" in provider) return;
      const { data: service, error: svcErr } = await admin
        .from("services")
        .insert({
          business_id: shopA!.businessId,
          name: "Cut",
          duration_minutes: 30,
          buffer_minutes: 0,
          price_pence: 2000,
          payment_mode: "full",
          deposit_type: "percent",
          deposit_value: 30,
          active: true,
        })
        .select("id")
        .single();
      if (svcErr || !service) throw new Error(svcErr?.message ?? "service");

      const start = new Date(Date.now() + 3 * 86400000).toISOString();
      const end = new Date(Date.now() + 3 * 86400000 + 30 * 60000).toISOString();
      const { data: staleBooking, error: bErr } = await admin
        .from("bookings")
        .insert({
          business_id: shopA!.businessId,
          provider_id: provider.id,
          service_id: service.id,
          customer_id: stale.id,
          buyer_name: "Stale Buyer",
          buyer_phone_e164: stale.phone,
          starts_at: start,
          ends_at: end,
          status: "confirmed",
          price_pence_snapshot: 2000,
          payment_mode_snapshot: "full",
          deposit_pence_snapshot: 2000,
          booking_ref: `BK-${hex8()}`,
          created_at: oldAt,
        })
        .select("id")
        .single();
      if (bErr || !staleBooking) throw new Error(bErr?.message ?? "booking");

      const mixedStart = new Date(Date.now() + 4 * 86400000).toISOString();
      const mixedEnd = new Date(
        Date.now() + 4 * 86400000 + 30 * 60000,
      ).toISOString();
      const { error: mixedBookErr } = await admin.from("bookings").insert({
        business_id: shopA!.businessId,
        provider_id: provider.id,
        service_id: service.id,
        customer_id: mixed.id,
        buyer_name: "Mixed Buyer",
        buyer_phone_e164: mixed.phone,
        starts_at: mixedStart,
        ends_at: mixedEnd,
        status: "confirmed",
        price_pence_snapshot: 2000,
        payment_mode_snapshot: "full",
        deposit_pence_snapshot: 2000,
        booking_ref: `BK-${hex8()}`,
        created_at: recentAt,
      });
      if (mixedBookErr) throw new Error(mixedBookErr.message);
      await touchCustomerLastActivity(admin, mixed.id, recentAt);

      const { error: mixedOrderErr } = await admin.from("orders").insert({
        business_id: shopA!.businessId,
        customer_id: mixed.id,
        order_ref: `TF-${hex8()}`,
        status: "DELIVERED",
        total_pence: 900,
        channel: "storefront",
        created_at: oldAt,
      });
      if (mixedOrderErr) throw new Error(mixedOrderErr.message);

      const { data: quote, error: qErr } = await admin
        .from("quotes")
        .insert({
          business_id: shopA!.businessId,
          customer_id: stale.id,
          quote_ref: `QT-${hex8()}`,
          status: "sent",
          title: "Old quote",
          duration_minutes: 30,
          deposit_type: "none",
          deposit_value: 0,
          total_pence: 2000,
          buyer_name: "Stale Buyer",
          buyer_phone_e164: stale.phone,
          created_at: oldAt,
        })
        .select("id")
        .single();
      if (qErr || !quote) throw new Error(qErr?.message ?? "quote");

      const live = await loadLiveCustomers();
      const twoYear = new Date();
      twoYear.setUTCFullYear(twoYear.getUTCFullYear() - 2);
      const twoYearCutoff = twoYear.toISOString();
      const liveStale = live.filter(
        (row) =>
          !throwawayIds.has(row.business_id) && activityAt(row) < twoYearCutoff,
      );

      let firstCount = 0;
      let secondCount = 0;
      if (liveStale.length === 0) {
        const first = await runCustomerAnonymise(admin);
        firstCount = first.anonymised;
        const second = await runCustomerAnonymise(admin);
        secondCount = second.anonymised;
      } else {
        const liveTimes = live
          .filter((row) => !throwawayIds.has(row.business_id))
          .map((row) => activityAt(row))
          .filter(Boolean)
          .sort();
        const minLive = liveTimes[0];
        assert(minLive, "live activity missing");
        const ancient = "1990-01-01T00:00:00.000Z";
        assert(
          ancient < minLive,
          `cannot isolate job; live min activity ${minLive}`,
        );
        await admin
          .from("customers")
          .update({ last_activity_at: ancient, created_at: ancient })
          .eq("id", stale.id);
        const cutoff = "1991-01-01T00:00:00.000Z";
        const isolatedLive = live.filter(
          (row) =>
            !throwawayIds.has(row.business_id) && activityAt(row) < cutoff,
        );
        assert(isolatedLive.length === 0, "ancient cutoff still hits live rows");
        const first = await admin.rpc("anonymise_inactive_customers", {
          p_cutoff: cutoff,
        });
        if (first.error) throw new Error(first.error.message);
        firstCount = Number(first.data ?? 0);
        const second = await admin.rpc("anonymise_inactive_customers", {
          p_cutoff: cutoff,
        });
        if (second.error) throw new Error(second.error.message);
        secondCount = Number(second.data ?? 0);
        console.log(
          `INFO  skipped 2-year global job; live stale=${liveStale.length}; used isolated cutoff`,
        );
      }

      assert(firstCount >= 1, `first run ${firstCount}`);
      assert(secondCount === 0, `second run ${secondCount}`);

      const { data: staleAfter } = await admin
        .from("customers")
        .select(
          "name, phone_e164, notes, tags, broadcast_opt_in, anonymised_at, addresses, channel_identifiers",
        )
        .eq("id", stale.id)
        .single();
      assert(staleAfter?.name === "Former customer", "stale name");
      assert(String(staleAfter?.phone_e164).startsWith("anon:"), "stale phone");
      assert(staleAfter?.notes == null, "notes cleared");
      assert(staleAfter?.tags == null, "tags cleared");
      assert(staleAfter?.broadcast_opt_in === false, "opt-in off");
      assert(staleAfter?.anonymised_at, "anonymised_at");

      const { data: bookingAfter } = await admin
        .from("bookings")
        .select("buyer_name, buyer_phone_e164")
        .eq("id", staleBooking.id)
        .single();
      assert(bookingAfter?.buyer_name == null, "booking name cleared");
      assert(bookingAfter?.buyer_phone_e164 == null, "booking phone cleared");

      const { data: quoteAfter } = await admin
        .from("quotes")
        .select("buyer_name, buyer_phone_e164, total_pence")
        .eq("id", quote.id)
        .single();
      assert(quoteAfter?.buyer_name == null, "quote name cleared");
      assert(quoteAfter?.buyer_phone_e164 == null, "quote phone cleared");
      assert(quoteAfter?.total_pence === 2000, "quote amount kept");

      const { data: orderAfter } = await admin
        .from("orders")
        .select(
          "total_pence, notes, status, refunded_amount_pence, stripe_payment_intent_id",
        )
        .eq("id", order.id)
        .single();
      assert(orderAfter?.total_pence === 2200, "order amount kept");
      assert(orderAfter?.notes === "order note", "order notes kept");
      assert(orderAfter?.status === "DELIVERED", "order status kept");
      assert(orderAfter?.refunded_amount_pence === 0, "refund amount kept");
      assert(
        orderAfter?.stripe_payment_intent_id === "pi_test_hardening",
        "payment id kept",
      );

      const { data: recentAfter } = await admin
        .from("customers")
        .select("name, anonymised_at")
        .eq("id", recent.id)
        .single();
      assert(
        recentAfter?.name === "Recent Buyer" && !recentAfter.anonymised_at,
        "recent untouched",
      );

      const { data: mixedAfter } = await admin
        .from("customers")
        .select("name, anonymised_at, last_activity_at")
        .eq("id", mixed.id)
        .single();
      assert(
        mixedAfter?.name === "Mixed Buyer" && !mixedAfter.anonymised_at,
        "recent booking keeps customer",
      );
    },
  );

  await check("erase and job share anonymise_customer; grants deny anon/auth", async () => {
    const eraseCust = await insertCustomer(shopA!, {
      name: "Erase Me",
      notes: "secret",
    });
    const { error: eraseOrderErr } = await admin.from("orders").insert({
      business_id: shopA!.businessId,
      customer_id: eraseCust.id,
      order_ref: `TF-${hex8()}`,
      status: "DELIVERED",
      total_pence: 1500,
      channel: "storefront",
    });
    if (eraseOrderErr) throw new Error(eraseOrderErr.message);
    const erased = await eraseCustomer(admin, {
      businessId: shopA!.businessId,
      customerId: eraseCust.id,
      requestedBy: "operator",
      recordRequest: false,
    });
    assert(
      erased.ok,
      erased.ok ? "" : "error" in erased ? erased.error : "blocked",
    );
    const { data: erasedRow } = await admin
      .from("customers")
      .select("name, phone_e164, anonymised_at, deleted_at, notes")
      .eq("id", eraseCust.id)
      .single();
    assert(erasedRow?.name === "Deleted customer", "erase name");
    assert(
      String(erasedRow?.phone_e164).startsWith("anon:"),
      "erase uses anon placeholder",
    );
    assert(erasedRow?.anonymised_at, "erase sets anonymised_at");
    assert(erasedRow?.deleted_at, "erase sets deleted_at");
    assert(erasedRow?.notes == null, "erase notes");

    const source = readFileSync(
      resolve(root, "src/lib/privacy/erase-customer.ts"),
      "utf8",
    );
    const job = readFileSync(
      resolve(root, "src/lib/cron/customer-anonymise.ts"),
      "utf8",
    );
    const sql = readFileSync(
      resolve(
        root,
        "supabase/migrations/20261231120000_customer_consent_anonymise.sql",
      ),
      "utf8",
    );
    assert(source.includes('rpc("anonymise_customer"'), "erase calls SQL anonymise");
    assert(job.includes("anonymise_inactive_customers"), "job calls inactive anonymise");
    assert(
      sql.includes("anonymise_customer(v_id, 'Former customer')"),
      "job uses same SQL",
    );

    const target = await insertCustomer(shopA!, { name: "Grant Target" });
    const anonRpc = await anon.rpc("anonymise_inactive_customers", {
      p_cutoff: new Date().toISOString(),
    });
    assert(anonRpc.error, "anon cannot execute job function");
    const authRpc = await shopA!.client.rpc("anonymise_customer", {
      p_customer_id: target.id,
      p_name: "Former customer",
    });
    assert(authRpc.error, "authenticated cannot execute anonymise_customer");
    const { data: still } = await admin
      .from("customers")
      .select("name")
      .eq("id", target.id)
      .single();
    assert(still?.name === "Grant Target", "denied rpc did not anonymise");
  });
} catch (err) {
  results.push(false);
  console.error(
    `FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`,
  );
} finally {
  for (const shop of shops) {
    try {
      await cleanupShop(shop);
    } catch (err) {
      results.push(false);
      console.error(
        `FAIL  cleanup — ${err instanceof Error ? err.message : JSON.stringify(err)}`,
      );
    }
  }
  const { data: leftover } = await admin
    .from("businesses")
    .select("slug")
    .like("slug", `zz-test-hard-%${tag}%`);
  if (leftover?.length) {
    results.push(false);
    console.error("FAIL  leftover throwaway shop");
  }
  const herbalAfter = await herbalSnapshot();
  if (herbalBefore.missing || herbalAfter.missing) {
    skip("herbal snapshot", "pilot shop not found");
  } else if (
    herbalBefore.updated_at !== herbalAfter.updated_at ||
    herbalBefore.customers !== herbalAfter.customers ||
    herbalBefore.orders !== herbalAfter.orders
  ) {
    results.push(false);
    console.error("FAIL  herbal-tisane-shop snapshot changed");
  } else {
    results.push(true);
    console.log("PASS  herbal-tisane-shop snapshot unchanged");
  }
}

const passed = results.filter(Boolean).length;
const failed = results.length - passed;
console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
process.exit(failed ? 1 : 0);
