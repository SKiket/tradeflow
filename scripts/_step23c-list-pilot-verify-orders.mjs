/**
 * List pilot (PILOT_SLUG) orders that look like verify-script leftovers.
 * Never deletes. Print for owner approval.
 */
import { createAdmin, loadVerifyEnv, PILOT_SLUG } from "./lib/verify-harness.mjs";

loadVerifyEnv();
const admin = createAdmin();

function maskPhone(phone) {
  const p = String(phone || "");
  if (p.length < 6) return "****";
  return `${p.slice(0, 4)}…${p.slice(-2)}`;
}

function guessScript(phone, status, created_at, order_ref) {
  const p = phone || "";
  if (/^\+447700900/.test(p)) {
    if (status === "AWAITING_PAYMENT" || status === "EXPIRED") {
      return "likely verify-payment-chase / confirm-payment / draft-order / awaiting-payment-change (mock +447700900xxx)";
    }
    if (status === "PENDING_CONFIRMATION") {
      return "likely verify-order-parse / draft-order / support-* (mock phone PENDING)";
    }
    return "verify script using mock +447700900xxx";
  }
  if (p === "+447733308706" || p === "+447700900093") {
    return "legacy sandbox verify phone";
  }
  if (order_ref && /VF-|TEST-|SEED-/i.test(order_ref)) {
    return `order_ref pattern ${order_ref}`;
  }
  return `status=${status} created=${created_at} — review`;
}

async function main() {
  const { data: pilot } = await admin
    .from("businesses")
    .select("id, slug, name")
    .eq("slug", PILOT_SLUG)
    .single();
  if (!pilot) throw new Error("pilot missing");

  const { data: customers } = await admin
    .from("customers")
    .select("id, phone_e164")
    .eq("business_id", pilot.id);

  const mockish = (customers ?? []).filter(
    (c) =>
      /^\+4477009/.test(c.phone_e164 || "") ||
      c.phone_e164 === "+447733308706",
  );
  const byId = new Map(mockish.map((c) => [c.id, c.phone_e164]));
  const cids = [...byId.keys()];

  console.log(`=== Pilot ${pilot.slug} verify-like inventory (NO DELETE) ===`);
  if (!cids.length) {
    console.log("No mock-phone customers found.");
    return;
  }

  const { data: orders } = await admin
    .from("orders")
    .select("id, status, created_at, customer_id, order_ref, total_pence")
    .eq("business_id", pilot.id)
    .in("customer_id", cids)
    .order("created_at", { ascending: false });

  const interesting = (orders ?? []).filter((o) =>
    [
      "AWAITING_PAYMENT",
      "EXPIRED",
      "PENDING_CONFIRMATION",
      "CANCELLED",
      "PAID",
    ].includes(o.status),
  );

  console.log(`count=${interesting.length}`);
  for (const o of interesting) {
    const phone = byId.get(o.customer_id);
    console.log(
      [
        o.id,
        o.status,
        o.created_at,
        `phone=${maskPhone(phone)}`,
        `ref=${o.order_ref ?? ""}`,
        `pence=${o.total_pence}`,
        guessScript(phone, o.status, o.created_at, o.order_ref),
      ].join(" | "),
    );
  }

  const { data: convos } = await admin
    .from("messages")
    .select("id, created_at, direction, customer_id")
    .eq("business_id", pilot.id)
    .in("customer_id", cids)
    .order("created_at", { ascending: false })
    .limit(40);
  console.log(`\nRecent messages on mock customers (sample): ${(convos ?? []).length}`);
  for (const m of convos ?? []) {
    console.log(
      `  msg ${m.id} ${m.created_at} ${m.direction} phone=${maskPhone(byId.get(m.customer_id))}`,
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
