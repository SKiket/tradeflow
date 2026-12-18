/**
 * Step 29a — Buyer tracking page shows carrier delivery status (EN/FR).
 * Throwaway ZZ-TEST-TRACK-* only. Never touches herbal-tisane-shop.
 */
import { randomUUID } from "node:crypto";
import {
  assertNotPilotBusiness,
  createAdmin,
  deleteTestBusiness,
  loadVerifyEnv,
  newRunId,
  PILOT_SLUG,
} from "./lib/verify-harness.mjs";

loadVerifyEnv();
process.env.TWILIO_DRY_RUN = "true";

const admin = createAdmin();
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const runId = newRunId("ctrk");
const tag = runId.replace(/^ctrk-/, "").slice(0, 10);
const results = [];

const EN = {
  PRE_TRANSIT: "Label created, waiting for the carrier",
  TRANSIT: "On its way",
  DELIVERED: "Delivered",
  RETURNED: "Returned to the seller",
  FAILURE:
    "Delivery problem. The seller has been told and will be in touch.",
};
const FR = {
  PRE_TRANSIT: "Étiquette créée, en attente du transporteur",
  TRANSIT: "En cours d'acheminement",
  DELIVERED: "Livré",
  RETURNED: "Retourné au vendeur",
  FAILURE:
    "Problème de livraison. Le vendeur a été informé et vous contactera.",
};

function record(name, passed, detail) {
  results.push({ name, passed, detail: detail ?? "" });
  console.log(`${passed ? "PASS" : "FAIL"} — ${name}`);
  if (detail) console.log(`       ${detail}`);
}

function strip(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

async function createShop() {
  const email = `zz-track-${tag}@example.com`;
  const password = `ZzTrack-${tag}!aA1`;
  const slug = `zz-test-track-${tag}`;
  const name = `ZZ-TEST-TRACK-${tag}`;
  if (slug === PILOT_SLUG || slug.startsWith("ek-pousser")) {
    throw new Error("refusing pilot");
  }
  const { data: created, error: uErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (uErr) throw uErr;
  const userId = created.user.id;
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const { data: business, error: bErr } = await admin
    .from("businesses")
    .insert({
      owner_user_id: userId,
      name,
      slug,
      stripe_subscription_status: "active",
      stripe_charges_enabled: true,
      whatsapp_phone_e164: phone,
    })
    .select("id, slug, name")
    .single();
  if (bErr) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    throw bErr;
  }
  await assertNotPilotBusiness(admin, business.id, "createShop");
  return { userId, business };
}

async function createOrder(businessId, { trackingStatus }) {
  const phone = `+4477009${String(
    Number.parseInt(randomUUID().replace(/-/g, "").slice(0, 5), 16) % 100000,
  ).padStart(5, "0")}`;
  const { data: customer, error: cErr } = await admin
    .from("customers")
    .insert({ business_id: businessId, phone_e164: phone })
    .select("id")
    .single();
  if (cErr) throw cErr;

  const orderRef = `TF-TRK${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const { data: order, error: oErr } = await admin
    .from("orders")
    .insert({
      business_id: businessId,
      customer_id: customer.id,
      order_ref: orderRef,
      status: "DISPATCHED",
      total_pence: 1500,
      refunded_amount_pence: 0,
      channel: "storefront",
      dispatch_tracking_number: `ZZTRK${randomUUID().slice(0, 8)}`,
      dispatch_carrier: "Royal Mail",
      tracking_status: trackingStatus,
      tracking_updated_at: trackingStatus ? now : null,
      created_at: now,
    })
    .select("id, order_ref")
    .single();
  if (oErr) throw oErr;
  return order;
}

async function fetchTracking(orderRef, lang) {
  const res = await fetch(`${BASE}/t/${encodeURIComponent(orderRef)}`, {
    headers: {
      "Accept-Language": lang === "fr" ? "fr-FR,fr;q=0.9" : "en-GB,en;q=0.9",
    },
    redirect: "manual",
  });
  const html = strip(await res.text());
  return { status: res.status, html };
}

async function main() {
  const started = Date.now();
  let shop = null;
  try {
    shop = await createShop();
    console.log(`Shop ${shop.business.slug} @ ${BASE}`);

    const cases = [
      { key: "null", trackingStatus: null },
      { key: "PRE_TRANSIT", trackingStatus: "PRE_TRANSIT" },
      { key: "TRANSIT", trackingStatus: "TRANSIT" },
      { key: "DELIVERED", trackingStatus: "DELIVERED" },
      { key: "RETURNED", trackingStatus: "RETURNED" },
      { key: "FAILURE", trackingStatus: "FAILURE" },
    ];

    const orders = {};
    for (const c of cases) {
      orders[c.key] = await createOrder(shop.business.id, {
        trackingStatus: c.trackingStatus,
      });
    }

    // Null: no carrier status marker
    const nullEn = await fetchTracking(orders.null.order_ref, "en");
    record(
      "null tracking_status → no carrier status line (EN)",
      nullEn.status === 200 &&
        !nullEn.html.includes("data-tf-carrier-tracking-status") &&
        !nullEn.html.includes(EN.PRE_TRANSIT) &&
        !nullEn.html.includes(EN.TRANSIT) &&
        !nullEn.html.includes(EN.FAILURE),
      `http=${nullEn.status}`,
    );

    for (const key of [
      "PRE_TRANSIT",
      "TRANSIT",
      "DELIVERED",
      "RETURNED",
      "FAILURE",
    ]) {
      const enPage = await fetchTracking(orders[key].order_ref, "en");
      const frPage = await fetchTracking(orders[key].order_ref, "fr");
      const enOk =
        enPage.status === 200 &&
        enPage.html.includes(`data-tf-carrier-tracking-status="${key}"`) &&
        enPage.html.includes(EN[key]) &&
        /Updated\s+/i.test(enPage.html);
      const frOk =
        frPage.status === 200 &&
        frPage.html.includes(`data-tf-carrier-tracking-status="${key}"`) &&
        frPage.html.includes(FR[key]) &&
        /Mis à jour\s+/i.test(frPage.html);
      record(`EN ${key} status text`, enOk, `http=${enPage.status}`);
      record(`FR ${key} status text`, frOk, `http=${frPage.status}`);
    }

    // UNKNOWN should also show nothing
    const unknown = await createOrder(shop.business.id, {
      trackingStatus: "UNKNOWN",
    });
    const unkEn = await fetchTracking(unknown.order_ref, "en");
    record(
      "UNKNOWN tracking_status → no carrier status line",
      unkEn.status === 200 &&
        !unkEn.html.includes("data-tf-carrier-tracking-status"),
      `http=${unkEn.status}`,
    );
  } finally {
    if (shop?.business?.id) {
      await deleteTestBusiness(admin, shop.business.id, {
        ownerUserId: shop.userId,
      });
      console.log(`cleaned up ${shop.business.slug}`);
    }
  }

  const failed = results.filter((r) => !r.passed).length;
  console.log("\n======== assertion table ========");
  for (const r of results) {
    console.log(`${r.passed ? "PASS" : "FAIL"} | ${r.name} | ${r.detail}`);
  }
  console.log(
    `\n${results.length - failed}/${results.length} passed in ${Date.now() - started}ms`,
  );
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
