/**
 * Step 23c — delete exact-slug test businesses only. Never touches PILOT_SLUG.
 *   node scripts/_step23c-delete-test-shops.mjs
 */
import { createAdmin, loadVerifyEnv, PILOT_SLUG } from "./lib/verify-harness.mjs";

loadVerifyEnv();
const admin = createAdmin();

const SLUGS = [
  "inbox-other-1788043104776",
  "step19-2d103ff7",
  "tenant-a",
  "tenant-b",
];

const TABLES = [
  "deletion_requests",
  "order_refunds",
  "disputes",
  "fraud_warnings",
  "order_items",
  "order_status_history",
  "orders",
  "messages",
  "pending_replays",
  "ai_knowledge_gaps",
  "ai_describe_usage",
  "analytics_cache",
  "broadcasts",
  "message_templates",
  "product_images",
  "product_variants",
  "products",
  "customers",
];

async function countEq(table, col, val) {
  const { count, error } = await admin
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq(col, val);
  if (error && !/schema cache|does not exist/i.test(error.message)) {
    console.warn(`count ${table}: ${error.message}`);
  }
  return count ?? 0;
}

async function deleteBusiness(b) {
  if (b.slug === PILOT_SLUG) {
    throw new Error("Refusing pilot");
  }
  const counts = {};
  for (const t of TABLES) {
    counts[t] = await countEq(t, "business_id", b.id);
  }

  const { data: orders } = await admin
    .from("orders")
    .select("id")
    .eq("business_id", b.id);
  const oids = (orders ?? []).map((o) => o.id);
  if (oids.length) {
    await admin.from("order_refunds").delete().in("order_id", oids);
    await admin.from("fraud_warnings").delete().in("order_id", oids);
    await admin.from("disputes").update({ order_id: null }).in("order_id", oids);
    await admin.from("order_items").delete().in("order_id", oids);
    await admin.from("order_status_history").delete().in("order_id", oids);
    await admin.from("orders").delete().in("id", oids);
  }

  for (const t of TABLES) {
    if (t === "orders" || t === "order_items" || t === "order_status_history" || t === "order_refunds") {
      continue;
    }
    const { error } = await admin.from(t).delete().eq("business_id", b.id);
    if (error && !/schema cache|does not exist/i.test(error.message)) {
      console.warn(`delete ${t}: ${error.message}`);
    }
  }

  await admin.from("businesses").delete().eq("id", b.id);
  let userDeleted = 0;
  if (b.owner_user_id) {
    const { error } = await admin.auth.admin.deleteUser(b.owner_user_id);
    if (!error) userDeleted = 1;
  }
  return { counts, userDeleted, ordersDeleted: oids.length };
}

async function main() {
  console.log("=== Step 23c exact-slug deletes ===");
  const totals = {};
  let users = 0;
  for (const slug of SLUGS) {
    if (slug === PILOT_SLUG) throw new Error("pilot in list");
    const { data: b, error } = await admin
      .from("businesses")
      .select("id, slug, name, owner_user_id")
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw error;
    if (!b) {
      console.log(`MISSING slug=${slug} (already gone)`);
      continue;
    }
    console.log(`Deleting ${b.slug} (${b.name}) ${b.id}`);
    const r = await deleteBusiness(b);
    users += r.userDeleted;
    for (const [k, v] of Object.entries(r.counts)) {
      totals[k] = (totals[k] ?? 0) + v;
    }
    totals.businesses = (totals.businesses ?? 0) + 1;
    totals.auth_users = (totals.auth_users ?? 0) + r.userDeleted;
    console.log(`  orders_deleted=${r.ordersDeleted} user_deleted=${r.userDeleted}`);
    console.log(`  pre-delete counts: ${JSON.stringify(r.counts)}`);
  }
  console.log("\n=== TOTALS (rows removed / present before delete) ===");
  console.log(JSON.stringify(totals, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
