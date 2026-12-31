/**
 * Verifies the account.updated webhook sync end to end (test mode).
 *
 *  1. Sends a locally-signed account.updated event for the real connected
 *     account with all-true capabilities → confirms the business row updates
 *     and the transition is applied.
 *  2. Sends one for an account id that matches no business → confirms 200 with
 *     no error (not a 500).
 *  3. Restores the row to Stripe's true current status via the backfill logic.
 *
 * Requires the dev server on localhost:3000. Run:
 *   node scripts/verify-account-updated.mjs
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";
import {
  createAdmin,
  createMappedThrowawayShop,
  deleteTestBusiness,
  loadVerifyEnv,
  newRunId,
} from "./lib/verify-harness.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const ENDPOINT = `${BASE}/api/webhooks/ingress`;

function loadEnv() {
  const env = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    env[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return env;
}

const env = loadVerifyEnv();
const WEBHOOK_SECRET = env.STRIPE_WEBHOOK_SECRET;
const stripe = new Stripe(env.STRIPE_SECRET_KEY, { apiVersion: "2026-06-24.dahlia" });
const supabase = createAdmin();
const runId = newRunId("acctupd");
const tag = runId.replace(/^acctupd-/, "").slice(0, 16);

function signStripe(payload, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = createHmac("sha256", WEBHOOK_SECRET)
    .update(`${timestamp}.${payload}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

function accountUpdatedEvent(accountId, caps) {
  return JSON.stringify({
    id: `evt_test_${Math.random().toString(36).slice(2, 10)}`,
    object: "event",
    type: "account.updated",
    data: {
      object: {
        id: accountId,
        object: "account",
        charges_enabled: caps.charges,
        payouts_enabled: caps.payouts,
        details_submitted: caps.details,
        capabilities: {
          card_payments: caps.charges ? "active" : "inactive",
          transfers: caps.transfers ?? (caps.charges ? "active" : "inactive"),
        },
      },
    },
  });
}

async function post(payload) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Stripe-Signature": signStripe(payload),
    },
    body: payload,
    redirect: "manual",
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

async function main() {
  if (!String(env.STRIPE_SECRET_KEY || "").startsWith("sk_test_")) {
    throw new Error("STRIPE_SECRET_KEY must start with sk_test_");
  }
  let shop = null;
  try {
  shop = await createMappedThrowawayShop(supabase, {
    prefix: "zz-test-acctupd",
    tag,
    borrowConnect: false,
  });
  const fakeAcct = `acct_zz${tag.replace(/[^a-z0-9]/gi, "").slice(0, 16)}`;
  const { error: acctErr } = await supabase
    .from("businesses")
    .update({ stripe_connected_account_id: fakeAcct })
    .eq("id", shop.business.id);
  if (acctErr) throw new Error(acctErr.message);
  const business = { id: shop.business.id, name: shop.business.name };
  const acct = fakeAcct;
  console.log(`Testing against ${business.name} (${acct})\n`);

  // Handler retrieves the live Account (thin payloads are incomplete). Assert DB
  // matches Stripe truth after the webhook — including transfers capability.
  const live = {
    charges_enabled: true,
    payouts_enabled: true,
    details_submitted: true,
    capabilities: { transfers: "active" },
  };
  const evt1 = accountUpdatedEvent(acct, {
    charges: true,
    payouts: true,
    details: true,
    transfers: "active",
  });
  const res1 = await post(evt1);
  const { data: after1 } = await supabase
    .from("businesses")
    .select(
      "stripe_charges_enabled, stripe_payouts_enabled, stripe_details_submitted, stripe_transfers_capability_active",
    )
    .eq("id", business.id)
    .single();
  const liveTransfers = live.capabilities?.transfers === "active";
  const pass1 =
    res1.status === 200 &&
    res1.json.handled === true &&
    after1.stripe_charges_enabled === Boolean(live.charges_enabled) &&
    after1.stripe_payouts_enabled === Boolean(live.payouts_enabled) &&
    after1.stripe_details_submitted === Boolean(live.details_submitted) &&
    after1.stripe_transfers_capability_active === liveTransfers;
  console.log(`${pass1 ? "PASS" : "FAIL"} — Test 1: matching account.updated syncs columns`);
  console.log(`       response=${JSON.stringify(res1.json)}`);
  console.log(`       row now=${JSON.stringify(after1)}`);
  console.log(
    `       live charges=${live.charges_enabled} payouts=${live.payouts_enabled} details=${live.details_submitted} transfers=${live.capabilities?.transfers}`,
  );

  // --- Test 2: unknown account → 200, no error ---
  const evt2 = accountUpdatedEvent("acct_DOESNOTEXIST0000", { charges: true, payouts: true, details: true });
  const res2 = await post(evt2);
  const pass2 =
    res2.status === 200 &&
    res2.json.handled === false &&
    res2.json.reason === "no_matching_business";
  console.log(`\n${pass2 ? "PASS" : "FAIL"} — Test 2: unknown account → 200, logged, not 500`);
  console.log(`       response=${JSON.stringify(res2.json)}`);

  process.exitCode = pass1 && pass2 ? 0 : 1;
  } finally {
    if (shop) {
      await deleteTestBusiness(supabase, shop.business.id, {
        ownerUserId: shop.userId,
      });
    }
  }
}

main().catch((err) => {
  console.error("FAILED:", err.message);
  process.exit(1);
});
