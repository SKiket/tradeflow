/**
 * Seller new-order alert and payment-received totals.
 * Pure checks, plus throwaway ZZ-TEST-ALERT-* fulfil sends that are stubbed.
 * Never touches herbal-tisane-shop. No real Twilio sends.
 *
 *   npx --yes tsx scripts/verify-seller-alert.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";

import type {
  SendWhatsAppMessageParams,
  SendWhatsAppMessageResult,
} from "../src/lib/channels/send/twilio-whatsapp.ts";
import { fulfilPaidOrder } from "../src/lib/orders/fulfil-order.ts";
import { createAdminClient } from "../src/lib/supabase/admin.ts";

import {
  getTemplateDefinition,
  toContentVariables,
} from "../src/lib/channels/templates/registry.ts";
import {
  sellerNewOrderTemplate,
  sellerNewOrderText,
  sellerOrderUrl,
} from "../src/lib/orders/seller-new-order-alert.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_MS = 120_000;
const BASE = "https://zz-test-alerts.example.com";
process.env.NEXT_PUBLIC_APP_URL = BASE;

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
    check(
      caseId,
      name,
      false,
      err instanceof Error
        ? err.message
        : typeof err === "object" && err && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err),
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type Row = {
  id: string;
  template_key: string;
  language: string;
  body: string;
  meta_status: string;
  twilio_content_sid: string | null;
  business_id: string | null;
};

function row(language: string, meta_status = "approved", sid: string | null = "HXzz"): Row {
  return {
    id: `zz-${language}`,
    template_key: "seller_new_order_alert",
    language,
    body: "",
    meta_status,
    twilio_content_sid: sid,
    business_id: null,
  };
}

function fakeClient(rows: Row[]): SupabaseClient {
  return {
    from() {
      let found = rows;
      const q = {
        select: () => q,
        eq: (col: keyof Row, v: unknown) => ((found = found.filter((r) => r[col] === v)), q),
        is: (col: keyof Row, v: unknown) => ((found = found.filter((r) => r[col] === v)), q),
        not: (col: keyof Row, _op: string, v: unknown) =>
          ((found = found.filter((r) => r[col] !== v)), q),
        limit: () => q,
        maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const ORDER_ID = "zz-order-123";
const LINK = `${BASE}/dashboard/orders/${ORDER_ID}`;
const order = (deliveryMethod: string | null, lang: string) => ({
  orderId: ORDER_ID,
  orderRef: "TF-ABC123",
  total: "£34.50",
  goodsPence: deliveryMethod === "delivery" ? 3000 : 3450,
  deliveryPence: deliveryMethod === "delivery" ? 450 : 0,
  deliveryMethod,
  lang,
});

function checkText(caseId: string, method: string, lang: string, kind: string, open: string) {
  const lines = sellerNewOrderText(order(method, lang), ["• 1× Tea"]).split("\n");
  const collect = method === "collect";
  const totalsOk = collect
    ? lines[4] === (lang === "fr" ? "Total payé par l'acheteur : £34.50" : "Total paid by buyer: £34.50")
    : lines[4] === (lang === "fr" ? "Articles : £30.00" : "Items: £30.00") &&
      lines[5] === (lang === "fr" ? "Livraison payée par l'acheteur : £4.50" : "Delivery paid by buyer: £4.50") &&
      lines[6] === (lang === "fr" ? "Total payé par l'acheteur : £34.50" : "Total paid by buyer: £34.50");
  check(
    caseId,
    `${lang} ${method} freeform`,
    lines[0] === "New paid order TF-ABC123!" &&
      lines[1] === kind &&
      lines[2] === "• 1× Tea" &&
      totalsOk &&
      lines.at(-1) === `${open}${LINK}` &&
      lines.at(-1)!.endsWith(`/dashboard/orders/${ORDER_ID}`),
    `${lines[1]} | ${lines.slice(4, collect ? 5 : 7).join(" / ")}`,
  );
}

async function main() {
  await withCap("a", "EN collect", () =>
    checkText("a", "collect", "en", "Collection order", "Open order: "),
  );
  await withCap("b", "EN delivery", () =>
    checkText("b", "delivery", "en", "Delivery order", "Open order: "),
  );
  await withCap("c", "FR", () => {
    checkText("c", "collect", "fr", "Commande à retirer", "Ouvrir la commande : ");
    checkText("c", "delivery", "fr", "Commande à livrer", "Ouvrir la commande : ");
  });

  await withCap("d", "fallback template", async () => {
    const want = JSON.stringify({
      key: "seller_new_order",
      variables: { ref: "TF-ABC123", buyer: "+447700900123", total: "£34.50" },
    });
    const broken = { from: () => { throw new Error("lookup down"); } } as unknown as SupabaseClient;
    const cases: Array<[string, SupabaseClient, string]> = [
      ["no row", fakeClient([]), "en"],
      ["draft row", fakeClient([row("en", "draft", null)]), "en"],
      ["approved without SID", fakeClient([row("en", "approved", null)]), "en"],
      ["only EN approved for FR seller", fakeClient([row("en")]), "fr"],
      ["lookup error", broken, "en"],
    ];
    for (const [name, client, lang] of cases) {
      const got = await sellerNewOrderTemplate(client, "zz-biz", order("collect", lang), "+447700900123");
      check("d", name, JSON.stringify(got) === want, got.key);
    }
  });

  await withCap("e", "new template", async () => {
    const def = getTemplateDefinition("seller_new_order_alert");
    check(
      "e",
      "registry entry",
      def?.category === "utility" &&
        def.variables.map((v) => v.name).join(",") === "ref,kind,total,url" &&
        def.bodies.en ===
          "New paid {{2}} order {{1}} for {{3}}. Open it in your Jelillow dashboard to review and prepare it: {{4}} Thank you." &&
        def.bodies.fr ===
          "Nouvelle commande payée ({{2}}) {{1}} pour {{3}}. Ouvrez-la dans votre tableau de bord Jelillow pour la consulter et la préparer : {{4}} Merci.",
    );
    check("e", "old key removed", getTemplateDefinition("seller_new_order_link") == null);
    check("e", "fallback key kept", getTemplateDefinition("seller_new_order")?.variables.map((v) => v.name).join(",") === "ref,buyer,total");
    const client = fakeClient([row("en"), row("fr")]);
    const cases: Array<[string, string | null, string]> = [
      ["en", "collect", "collection"],
      ["en", "delivery", "delivery"],
      ["fr", "collect", "retrait"],
      ["fr", "delivery", "livraison"],
      ["en", null, "delivery"],
    ];
    for (const [lang, method, kind] of cases) {
      const got = await sellerNewOrderTemplate(client, "zz-biz", order(method, lang), "+447700900123");
      const vars = toContentVariables("seller_new_order_alert", got.variables);
      check(
        "e",
        `${lang} ${method ?? "unset"}`,
        got.key === "seller_new_order_alert" &&
          JSON.stringify(vars) ===
            JSON.stringify({ 1: "TF-ABC123", 2: kind, 3: "£34.50", 4: LINK }),
        `${got.key} ${vars["2"]}`,
      );
    }
  });

  await withCap("f", "configured base URL", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://other.example.org/";
    const url = sellerOrderUrl(ORDER_ID);
    process.env.NEXT_PUBLIC_APP_URL = BASE;
    check("f", "uses NEXT_PUBLIC_APP_URL", url === `https://other.example.org/dashboard/orders/${ORDER_ID}`, url);
    const src = readFileSync(resolve(root, "src/lib/orders/seller-new-order-alert.ts"), "utf8");
    check("f", "no hardcoded domain", !/https?:\/\/|jelillow\.com/.test(src));
    const fulfil = readFileSync(resolve(root, "src/lib/orders/fulfil-order.ts"), "utf8");
    check(
      "f",
      "fulfil-order uses the alert helpers",
      fulfil.includes("sellerNewOrderText(alert, lines)") && fulfil.includes("sellerNewOrderTemplate("),
    );
  });

  await withCap("g", "stubbed fulfil totals", async () => {
    for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
      const l = line.trim();
      const eq = l.indexOf("=");
      if (!l || l.startsWith("#") || eq < 0) continue;
      process.env[l.slice(0, eq)] ??= l.slice(eq + 1).replace(/^(["'])(.*)\1$/, "$2");
    }
    process.env.TWILIO_DRY_RUN = "true";
    const admin = createAdminClient();
    const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const slug = `zz-test-alert-${tag}`.slice(0, 48);
    if (slug === "herbal-tisane-shop" || !slug.startsWith("zz-test-alert-")) {
      throw new Error("refusing");
    }
    let userId = "";
    let businessId = "";
    const sends: SendWhatsAppMessageParams[] = [];
    const stubSend = async (
      params: SendWhatsAppMessageParams,
    ): Promise<SendWhatsAppMessageResult> => {
      sends.push(params);
      return {
        sid: "SMstub",
        status: "queued",
        messageId: `stub-${sends.length}`,
        threadId: params.threadId ?? "stub-thread",
        customerId: params.customerId ?? "stub-customer",
        fromPhoneE164: "+447700900000",
        deliveryStatus: "simulated",
        simulated: true,
        sendMode: "freeform",
        templateKey: params.template?.key ?? null,
      };
    };
    try {
      const { data: user, error: uErr } = await admin.auth.admin.createUser({
        email: `${slug}@example.com`,
        password: `ZzAlert-${tag}!aA1`,
        email_confirm: true,
      });
      if (uErr) throw uErr;
      userId = user.user.id;
      const { data: business, error: bErr } = await admin
        .from("businesses")
        .insert({
          owner_user_id: userId,
          name: `ZZ-TEST-ALERT-${tag}`,
          slug,
          stripe_subscription_status: "active",
          whatsapp_phone_e164: "+447700900101",
          seller_whatsapp_phone_e164: "+447700900102",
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
          phone_e164: "+447700900103",
          name: `ZZ-TEST-ALERT ${tag}`,
          preferred_language: "en",
        })
        .select("id")
        .single();
      if (cErr) throw cErr;
      const { data: product, error: pErr } = await admin
        .from("products")
        .insert({
          business_id: businessId,
          name: "Alert Tea",
          price_pence: 2400,
          active: true,
        })
        .select("id")
        .single();
      if (pErr) throw pErr;
      const { data: variant, error: vErr } = await admin
        .from("product_variants")
        .insert({
          business_id: businessId,
          product_id: product.id,
          label: "Default",
          stock_quantity: 20,
          reserved_quantity: 1,
          track_inventory: false,
        })
        .select("id")
        .single();
      if (vErr) throw vErr;

      const makeOrder = async (
        method: "delivery" | "collect",
        fee: number,
        lang: "en" | "fr",
      ) => {
        await admin.from("customers").update({ preferred_language: lang }).eq("id", customer.id);
        const { data: row, error } = await admin
          .from("orders")
          .insert({
            business_id: businessId,
            customer_id: customer.id,
            thread_id: randomUUID(),
            channel: "whatsapp",
            status: "AWAITING_PAYMENT",
            total_pence: 2400,
            delivery_fee_pence: fee,
            delivery_method: method,
            order_ref: `TF-AL${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`,
          })
          .select("id, order_ref")
          .single();
        if (error) throw error;
        const { error: itemErr } = await admin.from("order_items").insert({
          order_id: row.id,
          business_id: businessId,
          product_variant_id: variant.id,
          quantity: 1,
          unit_price_pence: 2400,
        });
        if (itemErr) throw itemErr;
        sends.length = 0;
        const outcome = await fulfilPaidOrder(admin, row.id as string, {
          sendWhatsAppMessage: stubSend,
        });
        return { row, outcome };
      };

      const paid = await makeOrder("delivery", 749, "en");
      const buyerPaid = sends.find((s) => s.audience !== "seller");
      const sellerPaid = sends.find((s) => s.audience === "seller");
      check(
        "g",
        "delivery with fee buyer",
        paid.outcome.action === "fulfilled" &&
          Boolean(buyerPaid?.text.includes("Items: £24.00")) &&
          Boolean(buyerPaid?.text.includes("Delivery: £7.49")) &&
          Boolean(buyerPaid?.text.includes("Total paid: £31.49")) &&
          !buyerPaid?.text.includes("Total: £24.00"),
        buyerPaid?.text.replace(/\n/g, " | "),
      );
      check(
        "g",
        "delivery with fee seller",
        Boolean(sellerPaid?.text.includes("Items: £24.00")) &&
          Boolean(sellerPaid?.text.includes("Delivery paid by buyer: £7.49")) &&
          Boolean(sellerPaid?.text.includes("Total paid by buyer: £31.49")) &&
          !/seller receives|you receive/i.test(sellerPaid?.text ?? ""),
        sellerPaid?.text.replace(/\n/g, " | "),
      );
      check(
        "g",
        "template total is goods + delivery",
        sellerPaid?.template?.variables.total === "£31.49",
        String(sellerPaid?.template?.variables.total),
      );

      const free = await makeOrder("delivery", 0, "en");
      const buyerFree = sends.find((s) => s.audience !== "seller");
      const sellerFree = sends.find((s) => s.audience === "seller");
      check(
        "g",
        "free delivery buyer and seller",
        free.outcome.action === "fulfilled" &&
          Boolean(buyerFree?.text.includes("Delivery: Free")) &&
          Boolean(buyerFree?.text.includes("Total paid: £24.00")) &&
          Boolean(sellerFree?.text.includes("Free delivery")) &&
          Boolean(sellerFree?.text.includes("Total paid by buyer: £24.00")) &&
          sellerFree?.template?.variables.total === "£24.00",
        buyerFree?.text.replace(/\n/g, " | "),
      );

      const collect = await makeOrder("collect", 0, "en");
      const buyerCollect = sends.find((s) => s.audience !== "seller");
      const sellerCollect = sends.find((s) => s.audience === "seller");
      check(
        "g",
        "collection keeps one total paid line",
        collect.outcome.action === "fulfilled" &&
          Boolean(buyerCollect?.text.includes("Total paid: £24.00")) &&
          !buyerCollect?.text.includes("Delivery:") &&
          Boolean(sellerCollect?.text.includes("Total paid by buyer: £24.00")) &&
          !sellerCollect?.text.includes("Items:") &&
          sellerCollect?.template?.variables.total === "£24.00",
        buyerCollect?.text.replace(/\n/g, " | "),
      );

      const fr = await makeOrder("delivery", 749, "fr");
      const buyerFr = sends.find((s) => s.audience !== "seller");
      check(
        "g",
        "FR buyer text",
        fr.outcome.action === "fulfilled" &&
          Boolean(buyerFr?.text.includes("Articles : £24.00")) &&
          Boolean(buyerFr?.text.includes("Livraison : £7.49")) &&
          Boolean(buyerFr?.text.includes("Total payé : £31.49")),
        buyerFr?.text.replace(/\n/g, " | "),
      );
      const frSeller = sellerNewOrderText(
        {
          orderId: fr.row.id as string,
          orderRef: fr.row.order_ref as string,
          total: "£31.49",
          goodsPence: 2400,
          deliveryPence: 749,
          deliveryMethod: "delivery",
          lang: "fr",
        },
        ["• 1× Alert Tea"],
      );
      check(
        "g",
        "FR seller text",
        frSeller.includes("Articles : £24.00") &&
          frSeller.includes("Livraison payée par l'acheteur : £7.49") &&
          frSeller.includes("Total payé par l'acheteur : £31.49"),
        frSeller.replace(/\n/g, " | "),
      );
    } finally {
      if (businessId) {
        const { data: orders } = await admin.from("orders").select("id").eq("business_id", businessId);
        const orderIds = (orders ?? []).map((o) => o.id as string);
        if (orderIds.length) {
          await admin.from("order_status_history").delete().in("order_id", orderIds);
          await admin.from("order_items").delete().in("order_id", orderIds);
          await admin.from("orders").delete().in("id", orderIds);
        }
        await admin.from("inventory_movements").delete().eq("business_id", businessId);
        await admin.from("messages").delete().eq("business_id", businessId);
        const { data: products } = await admin.from("products").select("id").eq("business_id", businessId);
        const productIds = (products ?? []).map((p) => p.id as string);
        if (productIds.length) {
          await admin.from("product_variants").delete().in("product_id", productIds);
          await admin.from("products").delete().in("id", productIds);
        }
        await admin.from("customers").delete().eq("business_id", businessId);
        await admin.from("businesses").delete().eq("id", businessId).eq("slug", slug);
      }
      if (userId) await admin.auth.admin.deleteUser(userId);
      const { data: left } = businessId
        ? await admin.from("businesses").select("id").eq("slug", slug)
        : { data: [] };
      check("g", "throwaway shop removed", (left ?? []).length === 0);
    }
  });

  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e", "f", "g"]) {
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
