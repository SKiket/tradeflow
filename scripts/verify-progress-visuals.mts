/**
 * Order progress visuals: tracking milestone states and seller collect badges.
 * Throwaway ZZ-TEST-PROGRESS-* only. Never touches herbal-tisane-shop.
 * No sends. Reserved +447700900xxx only.
 *
 *   npx --yes tsx scripts/verify-progress-visuals.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";

import { collectBadge } from "../src/lib/orders/collect-badge.ts";
import {
  SELLER_STATUSES,
  statusBadgeClass,
  statusLabel,
} from "../src/lib/orders/display.ts";
import {
  fetchSellerOrdersList,
  readyForCollectionAtOf,
} from "../src/lib/orders/orders-list.ts";
import { ORDER_STATUS } from "../src/lib/orders/status.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";
import { collectMilestoneSteps } from "../src/lib/tracking/collect-tracking.ts";
import {
  DELIVERY_MILESTONES,
  milestoneStates,
} from "../src/lib/tracking/delivery-tracking.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PILOT_SLUG = "herbal-tisane-shop";
const CHECK_MS = 120_000;

for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
  const tline = line.trim();
  if (!tline || tline.startsWith("#")) continue;
  const eq = tline.indexOf("=");
  if (eq === -1) continue;
  const key = tline.slice(0, eq);
  const value = tline.slice(eq + 1).replace(/^(["'])(.*)\1$/, "$2");
  if (!process.env[key]) process.env[key] = value;
}

const admin = createAdminClient();
const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const READY = "2026-12-28T09:00:00.000Z";

const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: string[] = [];

function check(caseId: string, name: string, ok: boolean, detail = "") {
  results.push({ caseId, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${caseId} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function withCap(caseId: string, name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
  } catch (err) {
    check(caseId, name, false, err instanceof Error ? err.message : String(err));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function collectStates(status: string, ready: string | null) {
  return milestoneStates(
    collectMilestoneSteps("en", status, ready).map((step) => step.done),
  ).join(",");
}

function deliveryStates(status: string) {
  return milestoneStates(
    DELIVERY_MILESTONES.map((step) => step.reached.has(status)),
  ).join(",");
}

/** Real client, but ready_for_collection_at behaves as a missing column. */
function withoutReadyColumn(): SupabaseClient {
  return {
    from(table: string) {
      const builder = admin.from(table);
      const select = builder.select.bind(builder);
      builder.select = ((columns: string, ...rest: unknown[]) =>
        (select as (...args: unknown[]) => unknown)(
          columns.replace("ready_for_collection_at", "ready_for_collection_at_missing"),
          ...rest,
        )) as typeof builder.select;
      return builder;
    },
  } as unknown as SupabaseClient;
}

async function main() {
  let userId: string | null = null;
  let businessId: string | null = null;
  try {
    await withCap("a", "collect step states", () => {
      const cases: Array<[string, string, string | null, string]> = [
        ["PAID not ready", ORDER_STATUS.PAID, null, "current,todo,todo"],
        ["PAID ready", ORDER_STATUS.PAID, READY, "done,current,todo"],
        ["DELIVERED", ORDER_STATUS.DELIVERED, READY, "done,done,final"],
      ];
      for (const [name, status, ready, want] of cases) {
        const got = collectStates(status, ready);
        check("a", `collect ${name}`, got === want, got);
      }
    });

    await withCap("b", "delivery step states", () => {
      const cases: Array<[string, string]> = [
        [ORDER_STATUS.PAID, "done,current,todo,todo"],
        [ORDER_STATUS.DISPATCHED, "done,done,current,todo"],
        [ORDER_STATUS.DELIVERED, "done,done,done,final"],
      ];
      for (const [status, want] of cases) {
        const got = deliveryStates(status);
        check("b", `delivery ${status}`, got === want, got);
      }
    });

    await withCap("c", "collect badges", () => {
      const cases: Array<[string, string | null, string, string, string]> = [
        [ORDER_STATUS.PAID, null, "Paid, to prepare", "Payée, à préparer", "copalla-amber"],
        [ORDER_STATUS.PAID, READY, "Ready for collection", "Prête pour le retrait", "status-info"],
        [ORDER_STATUS.DELIVERED, null, "Collected", "Retirée", "status-paid"],
      ];
      for (const [status, ready, en, fr, tone] of cases) {
        for (const [lang, want] of [["en", en], ["fr", fr]] as const) {
          const badge = collectBadge({
            deliveryMethod: "collect",
            status,
            readyForCollectionAt: ready,
            lang,
          });
          check(
            "c",
            `${status} ${lang} ${want}`,
            badge?.label === want && badge.className.includes(tone),
            badge?.label ?? "null",
          );
        }
      }
    });

    await withCap("d", "delivery badges unchanged", () => {
      const unchanged = SELLER_STATUSES.every((status) =>
        (["delivery", null] as const).every(
          (deliveryMethod) =>
            collectBadge({
              deliveryMethod,
              status,
              readyForCollectionAt: READY,
              lang: "fr",
            }) === null,
        ),
      );
      check("d", "no collect badge on delivery orders", unchanged);
      check(
        "d",
        "generic delivery labels and tones",
        statusLabel(ORDER_STATUS.PAID) === "Paid" &&
          statusBadgeClass(ORDER_STATUS.PAID).includes("status-paid") &&
          statusLabel(ORDER_STATUS.DISPATCHED) === "Dispatched" &&
          statusBadgeClass(ORDER_STATUS.DISPATCHED).includes("status-info") &&
          statusLabel(ORDER_STATUS.DELIVERED) === "Delivered" &&
          statusBadgeClass(ORDER_STATUS.DELIVERED).includes("status-delivered"),
      );
    });

    await withCap("e", "orders list fallback", async () => {
      const slug = `zz-test-progress-${tag}`.slice(0, 48);
      const { data: created, error: uErr } = await admin.auth.admin.createUser({
        email: `zz-progress-${tag}@example.com`,
        password: `ZzProgress-${tag}!aA1`,
        email_confirm: true,
      });
      if (uErr) throw uErr;
      userId = created.user.id;
      const { data: business, error: bErr } = await admin
        .from("businesses")
        .insert({
          owner_user_id: userId,
          name: `ZZ-TEST-PROGRESS-${tag}`,
          slug,
          stripe_subscription_status: "active",
          stripe_charges_enabled: false,
          whatsapp_phone_e164: "+447700900881",
          delivery_collect_enabled: true,
          delivery_standard_enabled: true,
        })
        .select("id")
        .single();
      if (bErr) throw bErr;
      businessId = business.id as string;
      const { data: customer, error: cErr } = await admin
        .from("customers")
        .insert({
          business_id: businessId,
          phone_e164: "+447700900882",
          name: `ZZ-TEST-PROGRESS ${tag}`,
          preferred_language: "en",
        })
        .select("id")
        .single();
      if (cErr) throw cErr;
      const customerId = customer.id as string;
      const { error: oErr } = await admin.from("orders").insert({
        business_id: businessId,
        customer_id: customerId,
        thread_id: randomUUID(),
        channel: "whatsapp",
        status: ORDER_STATUS.PAID,
        total_pence: 500,
        order_ref: `TF-PV${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
        delivery_method: "collect",
        delivery_fee_pence: 0,
        ready_for_collection_at: READY,
      });
      if (oErr) throw oErr;

      const normal = await fetchSellerOrdersList(admin, businessId);
      check(
        "e",
        "orders list selects ready_for_collection_at",
        !normal.error &&
          normal.rows.length === 1 &&
          readyForCollectionAtOf(normal.rows[0]!) !== null,
        normal.error ?? "",
      );

      for (const scope of [undefined, customerId]) {
        const fallback = await fetchSellerOrdersList(
          withoutReadyColumn(),
          businessId,
          scope,
        );
        check(
          "e",
          `missing column fallback (${scope ? "customer" : "orders"})`,
          !fallback.error &&
            fallback.rows.length === 1 &&
            readyForCollectionAtOf(fallback.rows[0]!) === null &&
            (scope !== undefined || "packed_at" in fallback.rows[0]!),
          fallback.error ?? "",
        );
      }
    });
  } finally {
    if (businessId) {
      await admin.from("orders").delete().eq("business_id", businessId);
      await admin.from("customers").delete().eq("business_id", businessId);
      const { error } = await admin.from("businesses").delete().eq("id", businessId);
      if (error) check("cleanup", "delete shop", false, error.message);
    }
    if (userId) await admin.auth.admin.deleteUser(userId);
    const { data: leftover } = await admin
      .from("businesses")
      .select("slug")
      .like("slug", `zz-test-progress-${tag}%`);
    const { data: pilot } = await admin
      .from("businesses")
      .select("slug")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    console.log(`cleanup leftover=${leftover?.length ?? 0} pilot=${pilot?.slug ?? "MISSING"}`);
    if (leftover?.length || !pilot) check("cleanup", "cleanup", false);
  }

  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e"]) {
    const rows = results.filter((r) => r.caseId === caseId);
    const passed = rows.filter((r) => r.ok).length;
    console.log(
      `CASE ${caseId}: passed=${passed} failed=${rows.length - passed} skipped=${skipped.filter((s) => s === caseId).length}`,
    );
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped.length}`);
  if (failed > 0 || skipped.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
