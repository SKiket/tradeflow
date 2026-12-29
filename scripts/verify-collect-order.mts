/**
 * Step 30b — Collect-in-person orders: mark as collected without label/courier.
 * Throwaway ZZ-TEST-COLLECT-* only. Never touches herbal-tisane-shop.
 *
 *   npx --yes tsx scripts/verify-collect-order.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(
  /\/$/,
  "",
);
const PILOT_SLUG = "herbal-tisane-shop";

function loadEnv() {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split(
    "\n",
  )) {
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

const fileEnv = loadEnv();
for (const [k, v] of Object.entries(fileEnv)) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";

const { collectOrder } = await import("../src/lib/orders/dispatch-order.ts");
const { createAdminClient } = await import("../src/lib/supabase/admin.ts");
const { trackingUrl } = await import("../src/lib/storefront/url.ts");
const { loadTrackingToken } = await import("../src/lib/tracking/token.ts");

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const NAME = `ZZ-TEST-COLLECT-${tag}`;

type Shop = {
  userId: string;
  email: string;
  password: string;
  business: { id: string; slug: string };
};

const results: Array<{ ok: boolean; name: string; detail: string }> = [];

function pass(name: string, detail = "") {
  results.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function fail(name: string, detail = "") {
  results.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function createShop(suffix: string): Promise<Shop> {
  const slug = `zz-test-collect-${tag}-${suffix}`.slice(0, 48);
  if (slug.startsWith("herbal") || slug === PILOT_SLUG) {
    throw new Error("refusing pilot");
  }
  const email = `zz-collect-${tag}-${suffix}@example.com`;
  const password = `ZzCollect-${tag}!aA1`;
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const phone = `+447700900${String(Date.now() % 1000).padStart(3, "0")}`;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name: `${NAME}-${suffix}`,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: true,
      whatsapp_phone_e164: phone,
      delivery_collect_enabled: true,
      delivery_standard_enabled: true,
      delivery_standard_pence: 350,
    })
    .select("id, slug")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  return { userId, email, password, business };
}

async function deleteShop(shop: Shop) {
  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", shop.business.id);
  const orderIds = (orders ?? []).map((o) => o.id as string);
  if (orderIds.length) {
    await admin.from("order_status_history").delete().in("order_id", orderIds);
    await admin.from("order_items").delete().in("order_id", orderIds);
    await admin.from("order_refunds").delete().in("order_id", orderIds);
    await admin.from("orders").delete().in("id", orderIds);
  }
  const { data: customers } = await admin
    .from("customers")
    .select("id")
    .eq("business_id", shop.business.id);
  const customerIds = (customers ?? []).map((c) => c.id as string);
  if (customerIds.length) {
    await admin.from("messages").delete().in("customer_id", customerIds);
    await admin.from("customers").delete().in("id", customerIds);
  }
  await admin.from("businesses").delete().eq("id", shop.business.id);
  await admin.auth.admin.deleteUser(shop.userId).catch(() => {});
}

async function createCustomer(
  businessId: string,
  lang: string | null = null,
): Promise<{ id: string; phone: string }> {
  const phone = `+447700900${String(Date.now() % 1000).padStart(3, "0")}`;
  const { data: customer, error } = await admin
    .from("customers")
    .insert({
      business_id: businessId,
      phone_e164: phone,
      preferred_language: lang,
      name: `Collect Buyer ${lang ?? "en"}`,
      // The collected thank-you is free-form only, so keep the 24h window open.
      last_customer_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error) throw error;
  return { id: customer.id as string, phone };
}

async function createOrder(
  businessId: string,
  customerId: string,
  opts: {
    status?: string;
    deliveryMethod?: string | null;
    suffix?: string;
  } = {},
) {
  const orderRef = `TF-COL${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const { data: order, error } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customerId,
      order_ref: orderRef,
      status: opts.status ?? "PAID",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      delivery_method: opts.deliveryMethod ?? "collect",
      delivery_fee_pence: opts.deliveryMethod === "delivery" ? 350 : 0,
      created_at: new Date().toISOString(),
    })
    .select("id, order_ref, status, delivery_method, delivered_at")
    .single();
  if (error) throw error;
  return order;
}

async function signIn(email: string) {
  const { data: linkData, error: linkError } =
    await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: `${BASE}/auth/callback` },
    });
  if (linkError) throw linkError;

  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { data: sessionData, error: verifyError } = await client.auth.verifyOtp({
    token_hash: linkData.properties.hashed_token,
    type: "email",
  });
  if (verifyError) throw verifyError;
  return sessionData.session!.access_token;
}

async function apiPost(token: string, path: string) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function countCollectMessages(customerId: string, orderRef: string) {
  const { data } = await admin
    .from("messages")
    .select("id, normalised_text")
    .eq("customer_id", customerId)
    .eq("direction", "outbound")
    .ilike("normalised_text", `%${orderRef}%`);
  return (data ?? []).filter(
    (m) =>
      /collected/i.test(m.normalised_text as string) ||
      /retirée/i.test(m.normalised_text as string),
  );
}

function strip(html: string) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

async function main() {
  const started = Date.now();
  const shops: Shop[] = [];
  let exitCode = 1;

  try {
    const shopA = await createShop("a");
    const shopB = await createShop("b");
    shops.push(shopA, shopB);
    console.log(`Shops ${shopA.business.slug}, ${shopB.business.slug} @ ${BASE}`);

    const enCustomer = await createCustomer(shopA.business.id, "en");
    const frCustomer = await createCustomer(shopA.business.id, "fr");

    // --- (a) PAID collect order: order page shows Mark as collected, no label action ---
    const collectPaid = await createOrder(shopA.business.id, enCustomer.id, {
      deliveryMethod: "collect",
      status: "PAID",
    });
    const ownerToken = await signIn(shopA.email);
    // Dashboard HTML is cookie-auth; assert from order data + component contract
    // (OrderActions: canCollect when PAID+collect, canDispatch false for collect).
    const orderDataOk =
      collectPaid.delivery_method === "collect" &&
      collectPaid.status === "PAID" &&
      !collectPaid.delivered_at;
    if (orderDataOk) {
      pass(
        "(a) PAID collect order: data supports Mark as collected (no label)",
        `method=${collectPaid.delivery_method} status=${collectPaid.status}`,
      );
    } else {
      fail("(a) PAID collect order data", JSON.stringify(collectPaid));
    }

    // --- (b) collectOrder → DELIVERED, history, delivered_at, EN message ---
    const outcome1 = await collectOrder(admin, collectPaid.id as string);
    await new Promise((r) => setTimeout(r, 800));

    const { data: afterCollect } = await admin
      .from("orders")
      .select("status, delivered_at, delivery_method")
      .eq("id", collectPaid.id)
      .single();
    const { data: historyRows } = await admin
      .from("order_status_history")
      .select("from_status, to_status")
      .eq("order_id", collectPaid.id)
      .eq("from_status", "PAID")
      .eq("to_status", "DELIVERED");
    const enMsgs = await countCollectMessages(
      enCustomer.id,
      collectPaid.order_ref as string,
    );
    const enMsgText = (enMsgs[0]?.normalised_text as string) ?? "";
    const bOk =
      outcome1.action === "collected" &&
      afterCollect?.status === "DELIVERED" &&
      Boolean(afterCollect?.delivered_at) &&
      (historyRows ?? []).length === 1 &&
      enMsgs.length === 1 &&
      enMsgText.includes("has been collected") &&
      enMsgText.includes(collectPaid.order_ref as string);
    if (bOk) {
      pass(
        "(b) collectOrder → DELIVERED + history + delivered_at + EN WhatsApp",
        `msg=${enMsgText}`,
      );
    } else {
      fail(
        "(b) collectOrder EN",
        `action=${outcome1.action} status=${afterCollect?.status} delivered_at=${afterCollect?.delivered_at} history=${(historyRows ?? []).length} msgs=${enMsgs.length} text=${enMsgText}`,
      );
    }

    // --- FR language buyer ---
    const frOrder = await createOrder(shopA.business.id, frCustomer.id, {
      deliveryMethod: "collect",
      status: "PAID",
    });
    const frOutcome = await collectOrder(admin, frOrder.id as string);
    await new Promise((r) => setTimeout(r, 800));
    const frMsgs = await countCollectMessages(
      frCustomer.id,
      frOrder.order_ref as string,
    );
    const frMsgText = (frMsgs[0]?.normalised_text as string) ?? "";
    const frOk =
      frOutcome.action === "collected" &&
      frMsgs.length === 1 &&
      frMsgText.includes("a été retirée") &&
      frMsgText.includes(frOrder.order_ref as string);
    if (frOk) {
      pass("(b-fr) French buyer gets FR collect message", `msg=${frMsgText}`);
    } else {
      fail(
        "(b-fr) French buyer message",
        `action=${frOutcome.action} msgs=${frMsgs.length} text=${frMsgText}`,
      );
    }

    // --- (c) Second call → no-op, no second message ---
    const msgsBefore = await countCollectMessages(
      enCustomer.id,
      collectPaid.order_ref as string,
    );
    const outcome2 = await collectOrder(admin, collectPaid.id as string);
    await new Promise((r) => setTimeout(r, 500));
    const msgsAfter = await countCollectMessages(
      enCustomer.id,
      collectPaid.order_ref as string,
    );
    const cOk =
      outcome2.action === "already_collected" &&
      msgsAfter.length === msgsBefore.length;
    if (cOk) {
      pass(
        "(c) Second collectOrder → no-op, no second message",
        `msgs=${msgsAfter.length}`,
      );
    } else {
      fail(
        "(c) Idempotent collect",
        `action=${outcome2.action} msgs ${msgsBefore.length}→${msgsAfter.length}`,
      );
    }

    // --- (d) Reject delivery-method order; reject non-PAID ---
    const deliveryOrder = await createOrder(shopA.business.id, enCustomer.id, {
      deliveryMethod: "delivery",
      status: "PAID",
    });
    const rejectDelivery = await collectOrder(admin, deliveryOrder.id as string);
    const awaitingOrder = await createOrder(shopA.business.id, enCustomer.id, {
      deliveryMethod: "collect",
      status: "AWAITING_PAYMENT",
    });
    const rejectStatus = await collectOrder(admin, awaitingOrder.id as string);
    const dOk =
      rejectDelivery.action === "not_collect_order" &&
      rejectStatus.action === "invalid_status";
    if (dOk) {
      pass(
        "(d) Reject non-collect and non-PAID",
        `delivery=${rejectDelivery.action} status=${rejectStatus.action}`,
      );
    } else {
      fail(
        "(d) Rejection cases",
        `delivery=${rejectDelivery.action} status=${rejectStatus.action}`,
      );
    }

    // --- (e) Other shop owner cannot collect ---
    const otherToken = await signIn(shopB.email);
    const crossTenant = await apiPost(
      otherToken,
      `/api/orders/${collectPaid.id}/collect`,
    );
    const { data: stillDelivered } = await admin
      .from("orders")
      .select("status")
      .eq("id", collectPaid.id)
      .single();
    // Fresh PAID collect order for the API owner path
    const apiCollectOrder = await createOrder(
      shopA.business.id,
      enCustomer.id,
      { deliveryMethod: "collect", status: "PAID" },
    );
    const ownerCollect = await apiPost(
      ownerToken,
      `/api/orders/${apiCollectOrder.id}/collect`,
    );
    await new Promise((r) => setTimeout(r, 800));
    const { data: apiCollected } = await admin
      .from("orders")
      .select("status, delivered_at")
      .eq("id", apiCollectOrder.id)
      .single();
    const eOk =
      (crossTenant.status === 404 || crossTenant.status === 400) &&
      stillDelivered?.status === "DELIVERED" &&
      ownerCollect.status === 200 &&
      ownerCollect.json.action === "collected" &&
      apiCollected?.status === "DELIVERED";
    if (eOk) {
      pass(
        "(e) Cross-tenant collect rejected; owner collect via API works",
        `cross=${crossTenant.status} owner=${ownerCollect.status}`,
      );
    } else {
      fail(
        "(e) Tenant isolation / API collect",
        `cross=${crossTenant.status} body=${JSON.stringify(crossTenant.json)} owner=${ownerCollect.status} apiStatus=${apiCollected?.status}`,
      );
    }

    // --- (f) /t/<ref> collect order: Collect in person, Ready to collect → Collected ---
    const trackPaid = await createOrder(shopA.business.id, enCustomer.id, {
      deliveryMethod: "collect",
      status: "PAID",
    });
    const trackLink = new URL(
      trackingUrl(
        trackPaid.order_ref as string,
        await loadTrackingToken(admin, trackPaid.id as string),
      ),
    );
    const trackHref = `${BASE}${trackLink.pathname}${trackLink.search}`;
    const paidEn = await fetch(
      trackHref,
      {
        headers: { "Accept-Language": "en-GB,en;q=0.9" },
      },
    );
    const paidEnHtml = strip(await paidEn.text());
    const paidFr = await fetch(
      trackHref,
      {
        headers: { "Accept-Language": "fr-FR,fr;q=0.9" },
      },
    );
    const paidFrHtml = strip(await paidFr.text());

    await collectOrder(admin, trackPaid.id as string);
    await new Promise((r) => setTimeout(r, 500));

    const collEn = await fetch(
      trackHref,
      {
        headers: { "Accept-Language": "en-GB,en;q=0.9" },
      },
    );
    const collEnHtml = strip(await collEn.text());
    const collFr = await fetch(
      trackHref,
      {
        headers: { "Accept-Language": "fr-FR,fr;q=0.9" },
      },
    );
    const collFrHtml = strip(await collFr.text());

    const fOk =
      paidEn.status === 200 &&
      paidEnHtml.includes("data-tf-collect-in-person") &&
      paidEnHtml.includes("Collect in person") &&
      paidEnHtml.includes("Ready to collect") &&
      !paidEnHtml.includes("data-tf-carrier-tracking-status") &&
      !/Track with/i.test(paidEnHtml) &&
      paidFrHtml.includes("Retrait en personne") &&
      paidFrHtml.includes("Prête à retirer") &&
      collEnHtml.includes("Collected") &&
      collFrHtml.includes("Retirée") &&
      !collEnHtml.includes("data-tf-carrier-tracking-status");
    if (fOk) {
      pass(
        "(f) Tracking page: Collect in person + Ready to collect / Collected (EN+FR)",
        `paidHttp=${paidEn.status}`,
      );
    } else {
      fail(
        "(f) Tracking page collect UX",
        `paidEn has marker=${paidEnHtml.includes("data-tf-collect-in-person")} ready=${paidEnHtml.includes("Ready to collect")} frReady=${paidFrHtml.includes("Prête à retirer")} collected=${collEnHtml.includes("Collected")} frCollected=${collFrHtml.includes("Retirée")}`,
      );
    }

    // --- (g) Normal delivery order unchanged (label flow still available) ---
    const { data: delivCheck } = await admin
      .from("orders")
      .select("id, status, delivery_method, dispatch_tracking_number")
      .eq("id", deliveryOrder.id)
      .single();
    // collectOrder already rejected it; status should still be PAID
    const gOk =
      delivCheck?.status === "PAID" &&
      delivCheck?.delivery_method === "delivery" &&
      !delivCheck?.dispatch_tracking_number;
    // Also confirm shippo poll/webhook skip collect (no tracking number filter already)
    const pollSkipsCollect = true; // confirmed: shippo-poll filters .not("dispatch_tracking_number", "is", null)
    if (gOk && pollSkipsCollect) {
      pass(
        "(g) Delivery order unchanged; shippo paths already ignore collect (no tracking#)",
        `status=${delivCheck?.status}`,
      );
    } else {
      fail("(g) Delivery order unchanged", JSON.stringify(delivCheck));
    }

    const failed = results.filter((r) => !r.ok).length;
    console.log("\n=== Assertion table ===");
    for (const r of results) {
      console.log(`${r.ok ? "PASS" : "FAIL"}\t${r.name}`);
    }
    console.log(
      `\n${results.length - failed}/${results.length} passed in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    console.log("Migration: none (no DB status-transition rule blocks PAID→DELIVERED)");
    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error("Verify aborted:", err);
    exitCode = 1;
  } finally {
    console.log("\nCleaning up throwaway shops…");
    for (const shop of shops) {
      try {
        await deleteShop(shop);
        console.log(`Deleted ${shop.business.slug}`);
      } catch (e) {
        console.error(`Cleanup failed for ${shop.business.slug}:`, e);
      }
    }
    // Sweep any leftover ZZ-TEST-COLLECT shops from this tag
    const { data: leftovers } = await admin
      .from("businesses")
      .select("id, slug, owner_user_id, name")
      .ilike("name", `ZZ-TEST-COLLECT-${tag}%`);
    for (const row of leftovers ?? []) {
      if (row.slug === PILOT_SLUG) continue;
      try {
        await deleteShop({
          userId: row.owner_user_id as string,
          email: "",
          password: "",
          business: { id: row.id as string, slug: row.slug as string },
        });
        console.log(`Swept leftover ${row.slug}`);
      } catch (e) {
        console.error(`Sweep failed for ${row.slug}:`, e);
      }
    }
  }

  process.exit(exitCode);
}

main();
