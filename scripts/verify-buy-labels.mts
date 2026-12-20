/**
 * Step 34b-2c — seller buy labels APIs, merged PDF, seller messages.
 * Throwaway ZZ-TEST-BUYLB-* only. Never touches herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Stripe TEST only. Shippo TEST key only.
 *
 *   npx --yes tsx scripts/verify-buy-labels.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";

import { buyAllOrderLabels, buyLabelsForOrder } from "../src/lib/orders/buy-labels.ts";
import {
  containsRawShippoLeak,
  labelCopy,
  sellerLabelFailure,
} from "../src/lib/orders/label-copy.ts";
import {
  assertSafeLabelUrl,
  mergeLabelPdfs,
} from "../src/lib/orders/merge-label-pdfs.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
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
const shippoKey = process.env.SHIPPO_API_KEY?.trim() ?? "";
if (shippoKey && !shippoKey.startsWith("shippo_test_")) {
  console.error("Abort: SHIPPO_API_KEY must be a Shippo TEST key");
  process.exit(1);
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-BUYLB-${tag}`;
const UK_DISPATCH = {
  dispatch_address_line1: "27 Old Gloucester Street",
  dispatch_city: "London",
  dispatch_postcode: "WC1N 3AX",
};
const UK_DELIVERY = {
  line1: "10 Downing Street",
  city: "London",
  postcode: "SW1A 2AA",
  country: "GB",
};

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
};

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

function fakePhone(): string {
  return `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-buylb-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-buylb-${tag}-${suffix}@example.com`;
  const password = `ZzBuyLb-${tag}!aA1`;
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
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      ...UK_DISPATCH,
    })
    .select("id")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return { userId, email, password, businessId: business.id as string };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id, thread_id")
    .eq("business_id", shop.businessId);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  const threadIds = [
    ...new Set(
      (orders ?? [])
        .map((o) => (o as { thread_id?: string | null }).thread_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (threadIds.length) {
    await admin.from("messages").delete().in("thread_id", threadIds);
  }
  if (orderIds.length) {
    await admin.from("order_shipments").delete().in("order_id", orderIds);
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  const { data: products } = await admin
    .from("products")
    .select("id")
    .eq("business_id", shop.businessId);
  const productIds = (products ?? []).map((p) => p.id as string);
  if (productIds.length) {
    await admin.from("product_variants").delete().in("product_id", productIds);
    await admin.from("products").delete().in("id", productIds);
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
  await admin.from("businesses").delete().eq("id", shop.businessId);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function signIn(shop: Shop): Promise<{
  client: SupabaseClient;
  token: string;
}> {
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { data, error } = await client.auth.signInWithPassword({
    email: shop.email,
    password: shop.password,
  });
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) throw new Error("missing access token");
  return { client, token };
}

async function createCustomer(businessId: string) {
  const { data, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: fakePhone(),
      name: "Buy Labels Buyer",
      preferred_language: "en",
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function createCatalog(businessId: string) {
  const { data: product, error: pErr } = await admin
    .from("products")
    .insert({
      business_id: businessId,
      name: `ZZ BuyLb Tea ${tag}`,
      price_pence: 1500,
      active: true,
      size_class: "small",
    })
    .select("id")
    .single();
  if (pErr) throw pErr;
  const { data: variant, error: vErr } = await admin
    .from("product_variants")
    .insert({
      product_id: product.id,
      business_id: businessId,
      label: "default",
      track_inventory: false,
      stock_quantity: 0,
      reserved_quantity: 0,
      weight_grams: 500,
    })
    .select("id")
    .single();
  if (vErr) throw vErr;
  return { productId: product.id as string, variantId: variant.id as string };
}

async function createOrder(
  businessId: string,
  customerId: string,
  variantId: string,
  opts: {
    status?: string;
    deliveryMethod?: string | null;
    packed?: boolean;
    parcels?: Array<{ size: string; weightGrams: number; units?: number }>;
  } = {},
) {
  const parcels = opts.parcels ?? [{ size: "small", weightGrams: 500, units: 1 }];
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: `TF-BL${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      status: opts.status ?? "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.deliveryMethod ?? "delivery",
      delivery_service: "standard",
      delivery_fee_pence: opts.deliveryMethod === "collect" ? 0 : 449,
      delivery_courier_cost_pence: opts.deliveryMethod === "collect" ? 0 : 285,
      delivery_parcels: opts.deliveryMethod === "collect" ? null : parcels,
      packed_at: opts.packed ? new Date().toISOString() : null,
      packed_parcels: opts.packed ? parcels : null,
      shipping_address: opts.deliveryMethod === "collect" ? null : UK_DELIVERY,
    })
    .select("id, order_ref, status")
    .single();
  if (error) throw error;
  const { error: itemErr } = await admin.from("order_items").insert({
    order_id: order.id,
    business_id: businessId,
    product_variant_id: variantId,
    quantity: 1,
    unit_price_pence: 1500,
  });
  if (itemErr) throw itemErr;
  return order;
}

async function readOrder(orderId: string) {
  const { data, error } = await admin
    .from("orders")
    .select("id, status")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function readShipments(orderId: string) {
  const { data, error } = await admin
    .from("order_shipments")
    .select("id, parcel_index, tracking_number, label_url, label_cost_pence")
    .eq("order_id", orderId)
    .order("parcel_index", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

function sellerSafe(body: unknown): boolean {
  const text = JSON.stringify(body)
    .replace(/https:\/\/[^"]+/g, "")
    .replace(/"labelUrl":null/g, "")
    .replace(/"qrCodeUrl":null/g, "");
  return (
    !containsRawShippoLeak(text) &&
    !/shippo_shipment_id|shippo_transaction_id|label_cost_pence/i.test(text)
  );
}

async function api(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; json: Record<string, unknown>; buf: Buffer; headers: Headers }> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  const buf = Buffer.from(await response.arrayBuffer());
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: response.status, json, buf, headers: response.headers };
}

async function tinyPdf(label: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText(label, { x: 20, y: 100, size: 12 });
  return doc.save();
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 1;

  try {
    const en = labelCopy("en");
    const fr = labelCopy("fr");
    const costEn = sellerLabelFailure({
      reason: "label_cost_too_high",
      bought: 0,
      total: 1,
      lang: "en",
    });
    const costFr = sellerLabelFailure({
      reason: "label_cost_too_high",
      bought: 0,
      total: 1,
      lang: "fr",
    });
    const noneEn = sellerLabelFailure({
      reason: "no_suitable_service",
      bought: 0,
      total: 1,
      lang: "en",
    });
    const noneFr = sellerLabelFailure({
      reason: "no_suitable_service",
      bought: 0,
      total: 1,
      lang: "fr",
    });
    const partialEn = sellerLabelFailure({
      reason: "Shippo did not return a tracking number. The order was not dispatched.",
      bought: 1,
      total: 2,
      lang: "en",
    });
    const partialFr = sellerLabelFailure({
      reason: "Shippo could not purchase that label (ERROR).",
      bought: 1,
      total: 2,
      lang: "fr",
    });
    const addr = sellerLabelFailure({
      reason: "Set your dispatch address in Settings before buying a shipping label.",
      bought: 0,
      total: 1,
      lang: "en",
    });
    const post = sellerLabelFailure({
      reason: "Your dispatch postcode is not a valid UK postcode. Update it in Settings.",
      bought: 0,
      total: 1,
      lang: "fr",
    });
    const genericEn = sellerLabelFailure({
      reason: "Shippo returned an unreadable label cost.",
      bought: 0,
      total: 1,
      lang: "en",
    });
    const genericFr = sellerLabelFailure({
      reason: "object_id abc shippo_live",
      bought: 0,
      total: 1,
      lang: "fr",
    });
    const mappedOk =
      costEn.message === en.costTooHigh &&
      costEn.manualDispatch &&
      costFr.message === fr.costTooHigh &&
      noneEn.message === en.noService &&
      noneFr.message === fr.noService &&
      partialEn.message === en.partial(1, 2) &&
      partialEn.retry &&
      partialFr.message === fr.partial(1, 2) &&
      addr.message.startsWith("Set your dispatch address") &&
      post.message.startsWith("Your dispatch postcode") &&
      genericEn.message === en.genericFail &&
      genericFr.message === fr.genericFail &&
      !containsRawShippoLeak(partialEn.message) &&
      !containsRawShippoLeak(genericFr.message);
    if (mappedOk) pass("seller messages map engine reasons in EN and FR");
    else {
      fail(
        "seller messages",
        JSON.stringify({
          costEn,
          costFr,
          noneEn,
          noneFr,
          partialEn,
          partialFr,
          addr,
          post,
          genericEn,
          genericFr,
        }),
      );
    }

    const pdfA = await tinyPdf("A");
    const pdfB = await tinyPdf("B");
    const fetchMock = async (url: string) => {
      if (url === "https://labels.example.test/a.pdf") {
        return new Response(Buffer.from(pdfA), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      if (url === "https://labels.example.test/b.pdf") {
        return new Response(Buffer.from(pdfB), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      if (url === "https://labels.example.test/not.pdf") {
        return new Response("nope", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      if (url === "https://labels.example.test/big.pdf") {
        return new Response(Buffer.from(pdfA), {
          status: 200,
          headers: {
            "content-type": "application/pdf",
            "content-length": String(6 * 1024 * 1024),
          },
        });
      }
      if (url === "https://labels.example.test/redir.pdf") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://evil.example.test/x.pdf" },
        });
      }
      return new Response("missing", { status: 404 });
    };

    const merged = await mergeLabelPdfs(
      [
        "https://labels.example.test/a.pdf",
        "https://labels.example.test/b.pdf",
      ],
      fetchMock,
    );
    if (merged.ok) {
      const doc = await PDFDocument.load(merged.pdf);
      if (doc.getPageCount() === 2 && merged.merged === 2) {
        pass("merged PDF has 2 pages in order");
      } else fail("merged page count", String(doc.getPageCount()));
    } else fail("merged PDF", merged.error);

    const mixed = await mergeLabelPdfs(
      [
        "https://labels.example.test/a.pdf",
        "https://labels.example.test/not.pdf",
        "https://labels.example.test/big.pdf",
        "http://labels.example.test/a.pdf",
        "https://127.0.0.1/a.pdf",
        "https://192.168.1.9/a.pdf",
        "https://labels.example.test/redir.pdf",
        "https://labels.example.test/b.pdf",
      ],
      fetchMock,
    );
    const blockedHttp = assertSafeLabelUrl("http://labels.example.test/a.pdf");
    const blockedIp = assertSafeLabelUrl("https://127.0.0.1/a.pdf");
    const blockedPriv = assertSafeLabelUrl("https://10.0.0.4/a.pdf");
    if (
      mixed.ok &&
      mixed.merged === 2 &&
      mixed.skipped.length >= 5 &&
      !blockedHttp.ok &&
      !blockedIp.ok &&
      !blockedPriv.ok
    ) {
      pass(
        "unsafe or non-PDF labels skipped without crashing the file",
        `skipped=${mixed.skipped.map((row) => row.reason).join(",")}`,
      );
    } else {
      fail("unsafe label skip", JSON.stringify({ mixed, blockedHttp, blockedIp, blockedPriv }));
    }

    const noneMerged = await mergeLabelPdfs(
      ["http://labels.example.test/a.pdf"],
      fetchMock,
    );
    if (!noneMerged.ok && noneMerged.status === 422) {
      pass("nothing mergeable returns 422");
    } else fail("empty merge", JSON.stringify(noneMerged));

    let serverUp = false;
    try {
      const ping = await fetch(`${BASE}/login`, { method: "GET" });
      serverUp = ping.ok || ping.status === 307 || ping.status === 200;
    } catch {
      serverUp = false;
    }
    if (!serverUp) {
      skipped.push("API route checks skipped: localhost:3000 is not running");
    } else if (!shippoKey) {
      skipped.push("Shippo buy checks skipped: missing SHIPPO_API_KEY");
    } else {
      const shopA = await createShop("a");
      const shopB = await createShop("b");
      shops.push(shopA, shopB);
      const sessionA = await signIn(shopA);
      const sessionB = await signIn(shopB);
      const customerA = await createCustomer(shopA.businessId);
      const customerB = await createCustomer(shopB.businessId);
      const catalogA = await createCatalog(shopA.businessId);
      const catalogB = await createCatalog(shopB.businessId);

      const single = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true },
      );
      const singleRes = await api(
        sessionA.token,
        `/api/orders/${single.id}/labels`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept-Language": "en" },
          body: "{}",
        },
      );
      const singleShip = await readShipments(single.id as string);
      const singleOrder = await readOrder(single.id as string);
      const singleShape =
        singleRes.status === 200 &&
        singleRes.json.ok === true &&
        singleRes.json.bought === 1 &&
        singleRes.json.total === 1 &&
        Array.isArray(singleRes.json.parcels) &&
        !("label_cost_pence" in singleRes.json) &&
        sellerSafe(singleRes.json);
      if (
        singleShape &&
        singleShip.length === 1 &&
        singleOrder?.status === "DISPATCHED"
      ) {
        pass("single-parcel buy via route dispatches and hides costs");
      } else {
        fail(
          "single-parcel route",
          JSON.stringify({
            status: singleRes.status,
            json: singleRes.json,
            ships: singleShip.length,
            order: singleOrder,
          }),
        );
      }

      const two = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        {
          packed: true,
          parcels: [
            { size: "small", weightGrams: 500, units: 1 },
            { size: "small", weightGrams: 400, units: 1 },
          ],
        },
      );
      const twoRes = await api(sessionA.token, `/api/orders/${two.id}/labels`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": "en" },
        body: "{}",
      });
      const twoShip = await readShipments(two.id as string);
      const twoOrder = await readOrder(two.id as string);
      if (
        twoRes.status === 200 &&
        twoRes.json.ok === true &&
        twoRes.json.bought === 2 &&
        twoShip.length === 2 &&
        twoOrder?.status === "DISPATCHED" &&
        sellerSafe(twoRes.json)
      ) {
        pass("two-parcel buy via route stores both labels");
      } else {
        fail(
          "two-parcel route",
          JSON.stringify({
            status: twoRes.status,
            json: twoRes.json,
            ships: twoShip.length,
            order: twoOrder,
          }),
        );
      }

      const bulkOk1 = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true },
      );
      const bulkFail = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true },
      );
      const bulkOk2 = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true },
      );
      const seam = await buyAllOrderLabels({
        supabase: sessionA.client,
        orderIds: [
          bulkOk1.id as string,
          bulkFail.id as string,
          bulkOk2.id as string,
        ],
        lang: "en",
        buyOne: async (args) => {
          if (args.orderId === bulkFail.id) {
            return {
              ok: false,
              bought: 0,
              total: 1,
              failedIndex: 0,
              reason: "label_cost_too_high",
            };
          }
          const { buyOrderLabels } = await import(
            "../src/lib/orders/buy-order-labels.ts"
          );
          return buyOrderLabels(args);
        },
      });
      const failShips = await readShipments(bulkFail.id as string);
      const ok1 = await readOrder(bulkOk1.id as string);
      const ok2 = await readOrder(bulkOk2.id as string);
      const failOrder = await readOrder(bulkFail.id as string);
      const failRow = seam.results.find((row) => row.orderId === bulkFail.id);
      if (
        seam.totals.bought === 2 &&
        seam.totals.failed === 1 &&
        failShips.length === 0 &&
        ok1?.status === "DISPATCHED" &&
        ok2?.status === "DISPATCHED" &&
        failOrder?.status === "PAID" &&
        failRow?.message === en.costTooHigh &&
        sellerSafe(seam)
      ) {
        pass("buy-all continues after one injected failure");
      } else {
        fail("buy-all seam", JSON.stringify({ seam, failShips, ok1, ok2, failOrder }));
      }

      const capIds = Array.from({ length: 26 }, () => randomUUID());
      const capRes = await api(sessionA.token, "/api/orders/labels/buy-all", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": "en" },
        body: JSON.stringify({ orderIds: capIds }),
      });
      const capResults = Array.isArray(capRes.json.results)
        ? (capRes.json.results as Array<{ orderId: string; reason?: string }>)
        : [];
      const capSkip = capResults[25];
      if (
        capRes.status === 200 &&
        capResults.length === 26 &&
        capSkip?.reason === en.skippedCap &&
        sellerSafe(capRes.json)
      ) {
        pass("buy-all cap processes 25 and skips the rest");
      } else fail("buy-all cap", JSON.stringify(capRes.json));

      const unpacked = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: false },
      );
      const collect = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true, deliveryMethod: "collect" },
      );
      const unpaid = await createOrder(
        shopA.businessId,
        customerA,
        catalogA.variantId,
        { packed: true, status: "AWAITING_PAYMENT" },
      );
      const skipRes = await api(sessionA.token, "/api/orders/labels/buy-all", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": "en" },
        body: JSON.stringify({
          orderIds: [
            unpacked.id,
            collect.id,
            unpaid.id,
            single.id,
          ],
        }),
      });
      const skipRows = Array.isArray(skipRes.json.results)
        ? (skipRes.json.results as Array<{
            orderId: string;
            ok: boolean;
            reason?: string;
            skipped?: boolean;
          }>)
        : [];
      const unpackedShips = await readShipments(unpacked.id as string);
      const collectShips = await readShipments(collect.id as string);
      const unpaidShips = await readShipments(unpaid.id as string);
      const singleAgain = await readShipments(single.id as string);
      const skipReasons = skipRows.map((row) => row.reason);
      if (
        skipRes.status === 200 &&
        skipRows.every((row) => row.ok === false) &&
        skipReasons.includes(en.notPacked) &&
        skipReasons.includes(en.collectSkip) &&
        skipReasons.includes(en.unpaidSkip) &&
        skipReasons.includes(en.alreadyDispatched) &&
        unpackedShips.length === 0 &&
        collectShips.length === 0 &&
        unpaidShips.length === 0 &&
        singleAgain.length === 1 &&
        sellerSafe(skipRes.json)
      ) {
        pass("unpacked, collect, unpaid, dispatched orders skipped");
      } else {
        fail(
          "skip ineligible",
          JSON.stringify({
            skipRes: skipRes.json,
            unpackedShips: unpackedShips.length,
            collectShips: collectShips.length,
            unpaidShips: unpaidShips.length,
            singleAgain: singleAgain.length,
          }),
        );
      }

      const other = await createOrder(
        shopB.businessId,
        customerB,
        catalogB.variantId,
        { packed: true },
      );
      const otherBuy = await buyLabelsForOrder({
        supabase: sessionB.client,
        orderId: other.id as string,
        lang: "en",
      });
      const cross = await api(sessionA.token, "/api/orders/labels/buy-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds: [other.id] }),
      });
      const otherAfter = await readOrder(other.id as string);
      const otherShips = await readShipments(other.id as string);
      const printCross = await api(
        sessionA.token,
        `/api/orders/labels/print?orderIds=${other.id}`,
      );
      const printOwn = await api(
        sessionA.token,
        `/api/orders/labels/print?orderIds=${single.id},${two.id}`,
      );
      let printPages = 0;
      if (printOwn.headers.get("content-type")?.includes("application/pdf")) {
        const printed = await PDFDocument.load(printOwn.buf);
        printPages = printed.getPageCount();
      }
      if (
        otherBuy.ok &&
        otherAfter?.status === "DISPATCHED" &&
        otherShips.length === 1 &&
        cross.status === 200 &&
        Array.isArray(cross.json.results) &&
        (cross.json.results as Array<{ ok: boolean }>)[0]?.ok === false &&
        printCross.status === 404 &&
        printOwn.status === 200 &&
        printPages >= 2
      ) {
        pass("other shop order stays untouched and out of merged PDF");
      } else {
        fail(
          "cross-tenant",
          JSON.stringify({
            otherBuy,
            otherAfter,
            otherShips: otherShips.length,
            cross: cross.json,
            printCross: printCross.status,
            printOwn: printOwn.status,
            printPages,
            printType: printOwn.headers.get("content-type"),
          }),
        );
      }

      const leakBodies = [
        singleRes.json,
        twoRes.json,
        capRes.json,
        skipRes.json,
        cross.json,
      ];
      if (leakBodies.every(sellerSafe)) {
        pass("API bodies contain no raw Shippo text or ids");
      } else fail("raw shippo leak", JSON.stringify(leakBodies));
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(
      `\nAssertions: ${passed} passed, ${failed} failed (${results.length} total)`,
    );
    if (skipped.length) console.log(`Skipped: ${skipped.join("; ")}`);
    console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("verify-buy-labels crashed:", err);
    exitCode = 1;
  } finally {
    for (const shop of shops) {
      await deleteShop(shop).catch((e) =>
        console.error("cleanup failed", e instanceof Error ? e.message : e),
      );
    }
  }

  if (Date.now() - started > 120_000) {
    console.error("Exceeded 120s cap");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main();
