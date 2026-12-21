/**
 * Verifies CSV catalog import: template, preview, fail-closed validation,
 * create-only duplicates, conflicting fields, storefront + order_parse, and
 * cross-tenant isolation.
 *
 * Uses its own tagged test shops only — never writes to the pilot shop.
 * Requires the Next.js dev server.
 *
 *   node scripts/verify-csv-import.mjs
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createBrowserClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const ENDPOINT = `${BASE}/api/webhooks/ingress`;
const BUYER = "+447700900093";

function loadEnv() {
  const env = {};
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

const env = loadEnv();
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const anon = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const admin = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const TWILIO_TOKEN = env.TWILIO_AUTH_TOKEN;

const stamp = Date.now();
const CANDLE = `CSV Birch Candle ${stamp}`;
const SNEAKER = `CSV Oak Sneaker ${stamp}`;
const JACKET = `CSV Pine Jacket ${stamp}`;
const MAIN_SLUG = `csv-imp-main-${stamp}`;
const MAIN_EMAIL = `csv-import-main-${stamp}@tradeflow-test.local`;
const MAIN_PASSWORD = "CsvImportMain!123";
/** Dedicated inbound WhatsApp To-number for the main test shop (not the pilot sandbox). */
const MAIN_WHATSAPP = `+447700900${String(stamp % 1000).padStart(3, "0")}`;

const results = [];
function record(name, passed, detail) {
  results.push({ name, passed });
  console.log(`${passed ? "PASS" : "FAIL"} — ${name}`);
  if (detail) console.log(`       ${detail}`);
}

function header() {
  return "product_name,description,price_gbp,photo_url,active,variant_label,stock_quantity,low_stock_threshold,weight_grams";
}

function validCsv() {
  return [
    header(),
    `${CANDLE},"Soy candle in a tin.",14.00,,yes,,10,5,300`,
    `${SNEAKER},"Canvas sneaker.",42.00,,yes,Size 9,4,5,800`,
    `${SNEAKER},"Canvas sneaker.",42.00,,yes,Size 10,6,5,800`,
    `${JACKET},"Waxed cotton jacket.",89.00,,yes,Small,2,5,900`,
    `${JACKET},"Waxed cotton jacket.",89.00,,yes,Medium,3,5,900`,
    `${JACKET},"Waxed cotton jacket.",89.00,,yes,Large,1,5,900`,
  ].join("\n");
}

async function mintCookies(email, password) {
  const cookies = [];
  const supabase = createBrowserClient(url, anon, {
    cookies: {
      getAll() {
        return cookies.map((c) => ({ name: c.name, value: c.value }));
      },
      setAll(toSet) {
        for (const c of toSet) {
          const i = cookies.findIndex((x) => x.name === c.name);
          if (i >= 0) cookies[i] = { name: c.name, value: c.value };
          else cookies.push({ name: c.name, value: c.value });
        }
      },
    },
  });
  if (password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  } else {
    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });
    if (linkError) throw linkError;
    const { error: otpError } = await supabase.auth.verifyOtp({
      type: "email",
      token_hash: linkData.properties.hashed_token,
    });
    if (otpError) throw otpError;
  }
  return { supabase, cookies };
}

function cookieHeader(cookies) {
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

function applySetCookie(cookies, response) {
  const headers =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
  for (const headerLine of headers) {
    const pair = headerLine.split(";")[0];
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const i = cookies.findIndex((c) => c.name === name);
    if (i >= 0) cookies[i] = { name, value };
    else cookies.push({ name, value });
  }
}

async function setActive(cookies, businessId) {
  const response = await fetch(`${BASE}/api/dashboard/active-business`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookieHeader(cookies),
    },
    body: JSON.stringify({ businessId }),
  });
  applySetCookie(cookies, response);
  return response.ok;
}

async function importApi(cookies, csv, confirm) {
  const response = await fetch(`${BASE}/api/dashboard/products/import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookieHeader(cookies),
    },
    body: JSON.stringify({ csv, confirm }),
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function ensureUser(email, password) {
  const { data: listed } = await admin.auth.admin.listUsers();
  const existing = listed?.users?.find((u) => u.email === email);
  if (existing) {
    await admin.auth.admin.updateUserById(existing.id, { password });
    return existing.id;
  }
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  return data.user.id;
}

/** Throw if a Supabase delete/update returned an error. */
async function mustOk(label, result) {
  if (result?.error) {
    throw new Error(`cleanup failed (${label}): ${result.error.message}`);
  }
  return result;
}

async function deleteProducts(ids) {
  if (!ids.length) return 0;
  const { data: variants, error: variantSelectError } = await admin
    .from("product_variants")
    .select("id")
    .in("product_id", ids);
  if (variantSelectError) {
    throw new Error(
      `cleanup failed (product_variants select): ${variantSelectError.message}`,
    );
  }
  const variantIds = (variants ?? []).map((row) => row.id);
  if (variantIds.length) {
    await mustOk(
      "inventory_movements by variant_id",
      await admin.from("inventory_movements").delete().in("variant_id", variantIds),
    );
  }
  await mustOk(
    "product_images by product_id",
    await admin.from("product_images").delete().in("product_id", ids),
  );
  await mustOk(
    "product_variants by product_id",
    await admin.from("product_variants").delete().in("product_id", ids),
  );
  await mustOk(
    "products by id",
    await admin.from("products").delete().in("id", ids),
  );
  return ids.length;
}

async function deleteOrdersForBusinesses(businessIds) {
  if (!businessIds.length) return 0;
  const { data: orders, error } = await admin
    .from("orders")
    .select("id")
    .in("business_id", businessIds);
  if (error) throw new Error(`cleanup failed (orders select): ${error.message}`);
  const orderIds = (orders ?? []).map((row) => row.id);
  if (!orderIds.length) return 0;

  await mustOk(
    "order_refunds",
    await admin.from("order_refunds").delete().in("order_id", orderIds),
  );
  await mustOk(
    "fraud_warnings by order_id",
    await admin.from("fraud_warnings").delete().in("order_id", orderIds),
  );
  await mustOk(
    "disputes null order_id",
    await admin.from("disputes").update({ order_id: null }).in("order_id", orderIds),
  );
  await mustOk(
    "order_items",
    await admin.from("order_items").delete().in("order_id", orderIds),
  );
  await mustOk(
    "order_status_history",
    await admin.from("order_status_history").delete().in("order_id", orderIds),
  );
  await mustOk(
    "orders",
    await admin.from("orders").delete().in("id", orderIds),
  );
  return orderIds.length;
}

/**
 * Delete test shops and dependent rows in FK-safe order. Throws on any
 * delete error so silent leftover shops fail the script.
 */
async function deleteBusinesses(ids) {
  if (!ids.length) return { shops: 0, products: 0 };

  const { data: productRows, error: productSelectError } = await admin
    .from("products")
    .select("id")
    .in("business_id", ids);
  if (productSelectError) {
    throw new Error(`cleanup failed (products select): ${productSelectError.message}`);
  }
  const productIds = (productRows ?? []).map((row) => row.id);

  await deleteOrdersForBusinesses(ids);

  for (const table of [
    "ai_knowledge_gaps",
    "ai_describe_usage",
    "analytics_cache",
    "pending_replays",
    "messages",
    "inventory_movements",
    "disputes",
    "fraud_warnings",
    "deletion_requests",
    "broadcasts",
    "message_templates",
  ]) {
    const { error } = await admin.from(table).delete().in("business_id", ids);
    if (error && !/schema cache|does not exist|Could not find the table/i.test(error.message)) {
      throw new Error(`cleanup failed (${table}): ${error.message}`);
    }
  }

  await mustOk(
    "product_images by business_id",
    await admin.from("product_images").delete().in("business_id", ids),
  );
  await mustOk(
    "product_variants by business_id",
    await admin.from("product_variants").delete().in("business_id", ids),
  );
  await mustOk(
    "products by business_id",
    await admin.from("products").delete().in("business_id", ids),
  );
  await mustOk(
    "customers by business_id",
    await admin.from("customers").delete().in("business_id", ids),
  );
  await mustOk(
    "businesses",
    await admin.from("businesses").delete().in("id", ids),
  );

  return { shops: ids.length, products: productIds.length };
}

function signTwilio(webhookUrl, params) {
  const sorted = Object.keys(params).sort();
  let data = webhookUrl;
  for (const key of sorted) data += key + params[key];
  return createHmac("sha1", TWILIO_TOKEN).update(Buffer.from(data, "utf8")).digest("base64");
}

let sidCounter = Date.now();
function nextSid() {
  sidCounter += 1;
  return `SM${sidCounter.toString(16)}${Math.random().toString(16).slice(2, 8)}`;
}

async function sendWhatsApp(bodyText, toPhoneE164) {
  const full = {
    MessageSid: nextSid(),
    AccountSid: "ACtest",
    From: `whatsapp:${BUYER}`,
    To: `whatsapp:${toPhoneE164}`,
    ProfileName: "CSV Import Tester",
    Body: bodyText,
    NumMedia: "0",
  };
  const body = new URLSearchParams(full).toString();
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Source": "twilio-whatsapp",
      "X-TradeFlow-Verify": "1",
      "X-Twilio-Signature": signTwilio(ENDPOINT, full),
    },
    body,
    redirect: "manual",
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function waitForParse(messageId, attempts = 30) {
  for (let i = 0; i < attempts; i += 1) {
    const { data } = await admin
      .from("messages")
      .select("id, ai_parse_result")
      .eq("id", messageId)
      .maybeSingle();
    if (data?.ai_parse_result) return data;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/**
 * Confirm no csv-imp- shops remain, and none of this run's CSV product
 * names (Birch Candle / Oak Sneaker / Pine Jacket + stamp) are left.
 */
async function assertNoLeftovers() {
  const { data: leftoverShops, error: shopErr } = await admin
    .from("businesses")
    .select("id, slug")
    .like("slug", "csv-imp-%")
    .is("deleted_at", null);
  if (shopErr) throw new Error(`leftover shop check: ${shopErr.message}`);

  const { data: leftoverProducts, error: prodErr } = await admin
    .from("products")
    .select("id, name")
    .in("name", [CANDLE, SNEAKER, JACKET])
    .is("deleted_at", null);
  if (prodErr) throw new Error(`leftover product check: ${prodErr.message}`);

  return {
    shopsLeft: leftoverShops?.length ?? 0,
    productsLeft: leftoverProducts?.length ?? 0,
    leftoverShops: leftoverShops ?? [],
    leftoverProducts: leftoverProducts ?? [],
  };
}

async function main() {
  try {
    await fetch(`${BASE}/api/health`);
  } catch {
    console.error("Dev server not running. Start with: npm run dev");
    process.exit(1);
  }

  const createdIds = [];
  const tenantIds = [];
  const userIds = [];
  let cleanupShopsRemoved = 0;
  let cleanupProductsRemoved = 0;
  let cleanupFailed = null;

  try {
    const mainUserId = await ensureUser(MAIN_EMAIL, MAIN_PASSWORD);
    userIds.push(mainUserId);

    const { data: mainShop, error: mainShopError } = await admin
      .from("businesses")
      .insert({
        owner_user_id: mainUserId,
        slug: MAIN_SLUG,
        name: "CSV Import Test Shop",
        stripe_subscription_status: "active",
        whatsapp_phone_e164: MAIN_WHATSAPP,
      })
      .select("id, slug, name")
      .single();
    if (mainShopError) throw mainShopError;
    tenantIds.push(mainShop.id);

    // Seed name used by the duplicate-name fail-closed check (was on pilot).
    const { error: mugError } = await admin.from("products").insert({
      business_id: mainShop.id,
      name: "Classic Blue Mug",
      price_pence: 1200,
      active: true,
    });
    if (mugError) throw mugError;

    const { cookies } = await mintCookies(MAIN_EMAIL, MAIN_PASSWORD);
    await setActive(cookies, mainShop.id);

    const template = await fetch(`${BASE}/api/dashboard/products/import`, {
      headers: { Cookie: cookieHeader(cookies) },
    });
    const templateText = await template.text();
    record(
      "1a. Template downloads with Jelillow columns and example single + multi-variant rows",
      template.status === 200 &&
        templateText.includes("product_name") &&
        templateText.includes("price_gbp") &&
        templateText.includes("Example Soap Bar") &&
        templateText.includes("Example Tote Bag") &&
        templateText.includes("Natural") &&
        templateText.includes("Navy"),
      `status=${template.status} bytes=${templateText.length}`,
    );

    const csv = validCsv();
    const preview = await importApi(cookies, csv, false);
    const previewOk =
      preview.status === 200 &&
      preview.json.valid === true &&
      preview.json.productCount === 3 &&
      preview.json.variantCount === 6 &&
      preview.json.rowCount === 6;
    record(
      "1b. Preview of 3 products / 6 variants (1+2+3) is valid with those counts",
      previewOk,
      `status=${preview.status} products=${preview.json.productCount} variants=${preview.json.variantCount} rows=${preview.json.rowCount} errors=${preview.json.errors?.length ?? 0}`,
    );

    const confirmed = await importApi(cookies, csv, true);
    if (Array.isArray(confirmed.json.productIds)) {
      createdIds.push(...confirmed.json.productIds);
    }
    record(
      "1c. Confirm import creates exactly 3 products and 6 variants",
      confirmed.status === 200 &&
        confirmed.json.created === true &&
        confirmed.json.productCount === 3 &&
        confirmed.json.variantCount === 6 &&
        (confirmed.json.productIds?.length ?? 0) === 3,
      `status=${confirmed.status} created=${confirmed.json.created} ids=${(confirmed.json.productIds ?? []).join(",")}`,
    );

    const { data: dbProducts } = await admin
      .from("products")
      .select("id, name, product_variants(id, label, deleted_at)")
      .in("id", createdIds);
    const variantCounts = (dbProducts ?? []).map((row) => ({
      name: row.name,
      variants: (row.product_variants ?? []).filter((v) => !v.deleted_at).length,
    }));
    const dbOk =
      variantCounts.length === 3 &&
      variantCounts.some((row) => row.name === CANDLE && row.variants === 1) &&
      variantCounts.some((row) => row.name === SNEAKER && row.variants === 2) &&
      variantCounts.some((row) => row.name === JACKET && row.variants === 3);
    record(
      "1d. Database has the candle (1), sneaker (2) and jacket (3) variants",
      dbOk,
      JSON.stringify(variantCounts),
    );

    const store = await fetch(`${BASE}/s/${mainShop.slug}`, { cache: "no-store" });
    const storeHtml = await store.text();
    record(
      "2. Newly imported candle appears on the live public storefront",
      store.status === 200 && storeHtml.includes(CANDLE),
      `status=${store.status} hasCandle=${storeHtml.includes(CANDLE)}`,
    );

    const inbound = await sendWhatsApp(`Hi, I'd like one ${CANDLE}`, MAIN_WHATSAPP);
    const parsed = inbound.json.messageId
      ? await waitForParse(inbound.json.messageId)
      : null;
    const parse = parsed?.ai_parse_result;
    const item = parse?.items?.[0];
    const candleRow = (dbProducts ?? []).find((row) => row.name === CANDLE);
    const matched =
      inbound.status === 200 &&
      inbound.json.parseStored === true &&
      parse?.intent === "order" &&
      item?.matched_product_id === candleRow?.id &&
      (item?.match_confidence ?? 0) >= 0.6;
    record(
      "3. order_parse matches the imported candle (same pipeline as form-created products)",
      matched,
      JSON.stringify({
        status: inbound.status,
        parseStored: inbound.json.parseStored,
        intent: parse?.intent,
        matched_product_id: item?.matched_product_id,
        expected: candleRow?.id,
        confidence: item?.match_confidence,
      }),
    );

    const missingPrice = [
      header(),
      `${CANDLE} Extra,"Has a price.",9.00,,yes,,1,5,200`,
      `Broken Row ${stamp},"Missing price.",,,yes,,1,5,200`,
    ].join("\n");
    const beforeCount = (
      await admin
        .from("products")
        .select("id", { count: "exact", head: true })
        .eq("business_id", mainShop.id)
        .is("deleted_at", null)
    ).count;
    const blocked = await importApi(cookies, missingPrice, true);
    const afterCount = (
      await admin
        .from("products")
        .select("id", { count: "exact", head: true })
        .eq("business_id", mainShop.id)
        .is("deleted_at", null)
    ).count;
    const missingErr = (blocked.json.errors ?? []).find(
      (e) => e.field === "price_gbp" && e.row === 3,
    );
    record(
      "4. Missing price_gbp blocks the whole import and creates nothing",
      blocked.status === 400 &&
        blocked.json.valid === false &&
        Boolean(missingErr) &&
        beforeCount === afterCount,
      `status=${blocked.status} error=${missingErr?.message} countBefore=${beforeCount} after=${afterCount}`,
    );

    const duplicate = [
      header(),
      `Classic Blue Mug,"Should not import.",12.00,,yes,,1,5,200`,
      `${CANDLE} Two,"Also blocked because of the duplicate.",8.00,,yes,,1,5,200`,
    ].join("\n");
    const dupPreview = await importApi(cookies, duplicate, false);
    const dupConfirm = await importApi(cookies, duplicate, true);
    const dupErr = (dupPreview.json.errors ?? []).find((e) =>
      /already exists/i.test(e.message),
    );
    const confirmHasButtonBlocked =
      dupConfirm.status === 400 && dupConfirm.json.valid === false;
    record(
      "5. Existing catalog name is a duplicate and fail-closes the whole file",
      dupPreview.json.valid === false &&
        Boolean(dupErr) &&
        confirmHasButtonBlocked &&
        !(dupConfirm.json.productIds ?? []).length,
      `previewValid=${dupPreview.json.valid} dup=${dupErr?.message} confirm=${dupConfirm.status}`,
    );

    const conflict = [
      header(),
      `${CANDLE} Conflict,"Same product, two prices.",10.00,,yes,Red,1,5,200`,
      `${CANDLE} Conflict,"Same product, two prices.",12.00,,yes,Blue,1,5,200`,
    ].join("\n");
    const conflictPreview = await importApi(cookies, conflict, false);
    const conflictErr = (conflictPreview.json.errors ?? []).find((e) =>
      /conflicting prices/i.test(e.message),
    );
    record(
      "6. Same product_name with different prices is a conflicting-fields error",
      conflictPreview.json.valid === false && Boolean(conflictErr),
      conflictErr?.message ?? JSON.stringify(conflictPreview.json.errors),
    );

    const emailA = `csv-import-a-${stamp}@tradeflow-test.local`;
    const emailB = `csv-import-b-${stamp}@tradeflow-test.local`;
    const tenantUserA = await ensureUser(emailA, "CsvImportA!123");
    const tenantUserB = await ensureUser(emailB, "CsvImportB!123");
    userIds.push(tenantUserA, tenantUserB);
    const { data: bizA, error: bizAError } = await admin
      .from("businesses")
      .insert({
        owner_user_id: tenantUserA,
        slug: `csv-imp-a-${stamp}`,
        name: "CSV Import Tenant A",
        stripe_subscription_status: "active",
      })
      .select("id")
      .single();
    const { data: bizB, error: bizBError } = await admin
      .from("businesses")
      .insert({
        owner_user_id: tenantUserB,
        slug: `csv-imp-b-${stamp}`,
        name: "CSV Import Tenant B",
        stripe_subscription_status: "active",
      })
      .select("id")
      .single();
    if (bizAError || bizBError) throw bizAError || bizBError;
    tenantIds.push(bizA.id, bizB.id);

    await admin.from("products").insert({
      business_id: bizB.id,
      name: "Shared Catalog Name",
      price_pence: 500,
      active: true,
    });

    const { cookies: cookiesA } = await mintCookies(emailA, "CsvImportA!123");
    await setActive(cookiesA, bizA.id);
    const sharedCsv = [
      header(),
      `Shared Catalog Name,"Tenant A copy.",7.00,,yes,,3,5,200`,
    ].join("\n");
    const sharedPreview = await importApi(cookiesA, sharedCsv, false);
    const sharedConfirm = await importApi(cookiesA, sharedCsv, true);
    if (Array.isArray(sharedConfirm.json.productIds)) {
      createdIds.push(...sharedConfirm.json.productIds);
    }
    const { data: aProducts } = await admin
      .from("products")
      .select("id, name, business_id")
      .eq("business_id", bizA.id)
      .is("deleted_at", null);
    const { data: bProducts } = await admin
      .from("products")
      .select("id, name, business_id")
      .eq("business_id", bizB.id)
      .is("deleted_at", null);
    const aOnly = (aProducts ?? []).every((row) => row.business_id === bizA.id);
    const bUnchanged =
      (bProducts ?? []).length === 1 &&
      bProducts[0].name === "Shared Catalog Name";
    record(
      "7. Duplicate check is per-shop; tenant A can import a name tenant B already has, and rows stay on A",
      sharedPreview.json.valid === true &&
        sharedConfirm.status === 200 &&
        aOnly &&
        (aProducts ?? []).length === 1 &&
        bUnchanged,
      `previewValid=${sharedPreview.json.valid} aCount=${aProducts?.length} bCount=${bProducts?.length} bName=${bProducts?.[0]?.name}`,
    );
  } finally {
    try {
      // Also sweep any orphaned csv-imp-* shops from earlier silent failures
      // (never the pilot — those slugs are this script's namespace only).
      const { data: taggedShops, error: taggedErr } = await admin
        .from("businesses")
        .select("id, owner_user_id, slug")
        .like("slug", "csv-imp-%");
      if (taggedErr) {
        throw new Error(`cleanup failed (csv-imp- sweep select): ${taggedErr.message}`);
      }
      const sweepIds = [...new Set([
        ...tenantIds,
        ...(taggedShops ?? []).map((row) => row.id),
      ])];
      for (const row of taggedShops ?? []) {
        if (row.owner_user_id && !userIds.includes(row.owner_user_id)) {
          userIds.push(row.owner_user_id);
        }
      }

      let productsBefore = 0;
      if (sweepIds.length) {
        const { count, error: countErr } = await admin
          .from("products")
          .select("id", { count: "exact", head: true })
          .in("business_id", sweepIds);
        if (countErr) {
          throw new Error(`cleanup failed (product count): ${countErr.message}`);
        }
        productsBefore = count ?? 0;
      }

      // Orders (and order_items → variant FKs) must go before product deletes.
      await deleteOrdersForBusinesses(sweepIds);
      await deleteProducts(createdIds);
      const removed = await deleteBusinesses(sweepIds);
      cleanupShopsRemoved = removed.shops;
      cleanupProductsRemoved = productsBefore;

      for (const uid of userIds) {
        const { error } = await admin.auth.admin.deleteUser(uid);
        if (error && !/User not found/i.test(error.message)) {
          throw new Error(`cleanup failed (auth user ${uid}): ${error.message}`);
        }
      }
    } catch (err) {
      cleanupFailed = err instanceof Error ? err : new Error(String(err));
      console.error(cleanupFailed.message);
    }
  }

  let leftovers;
  try {
    leftovers = await assertNoLeftovers();
  } catch (err) {
    leftovers = { shopsLeft: -1, productsLeft: -1 };
    cleanupFailed =
      cleanupFailed ?? (err instanceof Error ? err : new Error(String(err)));
    console.error(cleanupFailed.message);
  }

  console.log(
    `cleanup: ${cleanupShopsRemoved} test shops, ${cleanupProductsRemoved} products removed, ${leftovers.productsLeft + leftovers.shopsLeft} left behind`,
  );
  if (leftovers.shopsLeft > 0 || leftovers.productsLeft > 0) {
    console.error(
      `leftovers: shops=${JSON.stringify(leftovers.leftoverShops)} products=${JSON.stringify(leftovers.leftoverProducts)}`,
    );
    cleanupFailed =
      cleanupFailed ??
      new Error(
        `cleanup left behind ${leftovers.shopsLeft} shops / ${leftovers.productsLeft} products`,
      );
  }

  const passed = results.every((r) => r.passed) && !cleanupFailed;
  console.log("\n========================================");
  console.log(passed ? "CSV IMPORT: PASSED" : "CSV IMPORT: FAILED");
  console.log("========================================");
  process.exit(passed ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
