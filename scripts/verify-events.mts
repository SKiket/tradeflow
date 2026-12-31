/**
 * Step 61–62 — seller events DB cases, door check-in hardening.
 * Throwaway ZZ-TEST-EVENTS-* only. Never writes herbal-tisane-shop.
 * TWILIO_DRY_RUN on. Fake +4477009xxxxx only.
 *
 *   npx --yes tsx scripts/verify-events.mts
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";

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
    const tline = line.trim();
    if (!tline || tline.startsWith("#")) continue;
    const eq = tline.indexOf("=");
    if (eq === -1) continue;
    let v = tline.slice(eq + 1);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[tline.slice(0, eq)] = v;
  }
  return env;
}

for (const [k, v] of Object.entries(loadEnv())) {
  if (!process.env[k]) process.env[k] = v;
}
process.env.TWILIO_DRY_RUN = "true";
process.env.TEMPLATES_ENABLED = "true";
process.env.RATE_LIMIT_DISABLED = "false";

const { refundWindow } = await import("../src/lib/events/refund-window.ts");
const { saveSellerEvent } = await import("../src/lib/events/seller-events.ts");
const { eventsCopy } = await import("../src/lib/events/copy.ts");
const {
  parseTicketScan,
  ticketQrCode,
  ticketQrPayload,
  doorToken,
  ticketOrderToken,
  ticketAccessToken,
} = await import("../src/lib/events/tokens.ts");
const { ownerCheckIn } = await import("../src/lib/events/check-in.ts");
const { POST: doorCheckInPost } = await import(
  "../src/app/api/door/[eventId]/check-in/route.ts"
);
const { bookingManageToken } = await import("../src/lib/bookings/manage-token.ts");
const { quoteAccessToken } = await import("../src/lib/quotes/quote-token.ts");

const admin = createAdmin();
const anon = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const tag = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
const results: boolean[] = [];
let skipped = 0;
const groups: Record<string, { passed: number; failed: number; skipped: number }> = {};

function groupOf(name: string): string {
  const match = name.match(/^(\d+)/);
  return match ? match[1] : "setup";
}

function bump(name: string, field: "passed" | "failed" | "skipped") {
  const key = groupOf(name);
  groups[key] ??= { passed: 0, failed: 0, skipped: 0 };
  groups[key][field] += 1;
}

async function check(name: string, fn: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded ${CHECK_MS}ms`)), CHECK_MS);
      }),
    ]);
    results.push(true);
    bump(name, "passed");
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push(false);
    bump(name, "failed");
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function raised(error: { message?: string } | null, token: string) {
  const message = error?.message ?? "";
  if (!message.includes(token)) {
    throw new Error(`expected ${token}, got ${message || "no error"}`);
  }
}

function inDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

type Shop = {
  userId: string;
  email: string;
  password: string;
  businessId: string;
  slug: string;
  client: SupabaseClient;
};

async function signIn(email: string, password: string): Promise<SupabaseClient> {
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return client;
}

async function makeShop(suffix: string): Promise<Shop> {
  const created = await createMappedThrowawayShop(admin, {
    prefix: `zz-test-events-${suffix}`,
    tag,
    borrowConnect: false,
    extra: {
      name: `ZZ-TEST-EVENTS-${tag}-${suffix}`,
      feature_flags: { events: true },
    },
  });
  if (created.business.slug === PILOT_SLUG) throw new Error("refusing pilot");
  const client = await signIn(created.email, created.password);
  return {
    userId: created.userId,
    email: created.email,
    password: created.password,
    businessId: created.business.id as string,
    slug: created.business.slug as string,
    client,
  };
}

async function remaining(eventId: string, typeId: string): Promise<number> {
  const { data, error } = await admin.rpc("available_tickets", { p_event_id: eventId });
  if (error) throw error;
  const row = (data ?? []).find((item: { ticket_type_id: string }) => item.ticket_type_id === typeId);
  return Number(row?.remaining ?? -1);
}

async function insertEvent(params: {
  businessId: string;
  title: string;
  status: "draft" | "published" | "cancelled";
  startsAt: string;
  quantity: number;
  maxPerOrder?: number;
  pricePence?: number;
}) {
  const { data: event, error } = await admin
    .from("events")
    .insert({
      business_id: params.businessId,
      title: params.title,
      venue: "Village hall",
      starts_at: params.startsAt,
      status: params.status,
      cancelled_at: params.status === "cancelled" ? new Date().toISOString() : null,
    })
    .select("id")
    .single();
  if (error || !event) throw error ?? new Error("event insert");
  const { data: type, error: tErr } = await admin
    .from("ticket_types")
    .insert({
      event_id: event.id,
      business_id: params.businessId,
      name: "General",
      price_pence: params.pricePence ?? 1500,
      quantity: params.quantity,
      max_per_order: params.maxPerOrder ?? 6,
    })
    .select("id")
    .single();
  if (tErr || !type) throw tErr ?? new Error("type insert");
  return { eventId: event.id as string, typeId: type.id as string };
}

async function reserve(params: {
  eventId: string;
  typeId: string;
  qty: number;
  name?: string;
  phone: string;
}) {
  return admin.rpc("reserve_tickets", {
    p_event_id: params.eventId,
    p_items: [{ ticket_type_id: params.typeId, quantity: params.qty }],
    p_buyer_name: params.name ?? "Buyer One",
    p_buyer_phone_e164: params.phone,
    p_buyer_lang: "en",
  });
}

async function markPaid(orderId: string, ticketIds: string[]) {
  const { error: oErr } = await admin
    .from("ticket_orders")
    .update({ status: "paid", paid_at: new Date().toISOString(), hold_expires_at: null })
    .eq("id", orderId);
  if (oErr) throw oErr;
  const { error: tErr } = await admin.from("tickets").update({ status: "valid" }).in("id", ticketIds);
  if (tErr) throw tErr;
}

function rpcRow(data: unknown): { ticket_order_id: string; ticket_ids: string[] } {
  const row = Array.isArray(data) ? data[0] : data;
  assert(row && typeof row === "object", "reserve returned no row");
  const rec = row as { ticket_order_id: string; ticket_ids: string[] };
  assert(rec.ticket_order_id && Array.isArray(rec.ticket_ids), "reserve missing ids");
  return rec;
}

function checkInRow(data: unknown): { result: string; holder_name: string | null } {
  const row = Array.isArray(data) ? data[0] : data;
  assert(row && typeof row === "object", "check-in returned no row");
  return row as { result: string; holder_name: string | null };
}

async function paidTicket(params: {
  eventId: string;
  typeId: string;
  phone: string;
  name?: string;
}): Promise<{ id: string; ref: string; version: number }> {
  const { data, error } = await reserve({
    eventId: params.eventId,
    typeId: params.typeId,
    qty: 1,
    phone: params.phone,
    name: params.name,
  });
  if (error) throw error;
  const row = rpcRow(data);
  await markPaid(row.ticket_order_id, row.ticket_ids);
  const { data: ticket } = await admin
    .from("tickets")
    .select("id, ref, access_token_version, status")
    .eq("id", row.ticket_ids[0]!)
    .single();
  assert(ticket?.status === "valid", `paid status ${ticket?.status}`);
  return {
    id: ticket!.id as string,
    ref: ticket!.ref as string,
    version: Number(ticket!.access_token_version),
  };
}

async function ticketRow(id: string) {
  const { data, error } = await admin
    .from("tickets")
    .select("status, checked_in_at, checked_in_by, checked_in_via, access_token_version")
    .eq("id", id)
    .single();
  if (error) throw error;
  return data!;
}

async function doorHttp(eventId: string, token: string, ref: string, ip: string) {
  const response = await doorCheckInPost(
    new NextRequest(`http://localhost/api/door/${eventId}/check-in`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify({ t: token, ref }),
    }),
    { params: Promise.resolve({ eventId }) },
  );
  const json = (await response.json().catch(() => ({}))) as {
    result?: string;
    holder_name?: string | null;
    error?: string;
  };
  return { status: response.status, json };
}

let shopA: Shop | null = null;
let shopB: Shop | null = null;
let herbalBefore: string | null = null;

async function main() {
  const { data: herbal } = await admin
    .from("businesses")
    .select("updated_at, id")
    .eq("slug", PILOT_SLUG)
    .maybeSingle();
  herbalBefore = (herbal?.updated_at as string | undefined) ?? null;
  console.log(`herbal updated_at before: ${herbalBefore}`);

  try {
    shopA = await makeShop("a");
    shopB = await makeShop("b");
    const phone = phoneFromRunId(`events-${tag}`, 1);
    const phone2 = phoneFromRunId(`events-${tag}`, 2);
    const phone3 = phoneFromRunId(`events-${tag}`, 3);

    const mainEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Hold gig",
      status: "published",
      startsAt: inDays(10),
      quantity: 4,
    });

    await check("1 reserve holds seats and remaining drops", async () => {
      const before = await remaining(mainEvent.eventId, mainEvent.typeId);
      assert(before === 4, `start remaining ${before}`);
      const { data, error } = await reserve({
        eventId: mainEvent.eventId,
        typeId: mainEvent.typeId,
        qty: 2,
        phone,
      });
      if (error) throw error;
      const row = rpcRow(data);
      assert(row.ticket_ids.length === 2, "expected 2 held tickets");
      const after = await remaining(mainEvent.eventId, mainEvent.typeId);
      assert(after === 2, `remaining after hold ${after}`);
    });

    await check("2 sold_out when requesting more than remaining", async () => {
      const { error } = await reserve({
        eventId: mainEvent.eventId,
        typeId: mainEvent.typeId,
        qty: 3,
        phone: phone2,
      });
      raised(error, "sold_out");
    });

    const lastSeat = await insertEvent({
      businessId: shopA.businessId,
      title: "Last seat",
      status: "published",
      startsAt: inDays(11),
      quantity: 1,
      maxPerOrder: 1,
    });

    await check("3 concurrent last seat: exactly one wins", async () => {
      const [one, two] = await Promise.all([
        reserve({
          eventId: lastSeat.eventId,
          typeId: lastSeat.typeId,
          qty: 1,
          phone,
          name: "Racer A",
        }),
        reserve({
          eventId: lastSeat.eventId,
          typeId: lastSeat.typeId,
          qty: 1,
          phone: phone2,
          name: "Racer B",
        }),
      ]);
      const wins = [one, two].filter((row) => !row.error);
      const losses = [one, two].filter((row) => row.error);
      assert(wins.length === 1, `wins ${wins.length}`);
      assert(losses.length === 1, `losses ${losses.length}`);
      raised(losses[0]!.error, "sold_out");
      const left = await remaining(lastSeat.eventId, lastSeat.typeId);
      assert(left === 0, `remaining ${left}`);
    });

    const expireEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Expire hold",
      status: "published",
      startsAt: inDays(12),
      quantity: 1,
      maxPerOrder: 1,
    });

    await check("4 expired hold frees the seat", async () => {
      const { data, error } = await reserve({
        eventId: expireEvent.eventId,
        typeId: expireEvent.typeId,
        qty: 1,
        phone,
      });
      if (error) throw error;
      const held = rpcRow(data);
      assert((await remaining(expireEvent.eventId, expireEvent.typeId)) === 0, "seat not held");
      const { error: expErr } = await admin
        .from("ticket_orders")
        .update({ hold_expires_at: new Date(Date.now() - 60_000).toISOString() })
        .eq("id", held.ticket_order_id);
      if (expErr) throw expErr;
      assert((await remaining(expireEvent.eventId, expireEvent.typeId)) === 1, "seat not freed");
      const second = await reserve({
        eventId: expireEvent.eventId,
        typeId: expireEvent.typeId,
        qty: 1,
        phone: phone2,
      });
      if (second.error) throw second.error;
    });

    await check("5 too_many when qty > max_per_order", async () => {
      const limited = await insertEvent({
        businessId: shopA.businessId,
        title: "Max two",
        status: "published",
        startsAt: inDays(13),
        quantity: 10,
        maxPerOrder: 2,
      });
      const { error } = await reserve({
        eventId: limited.eventId,
        typeId: limited.typeId,
        qty: 3,
        phone,
      });
      raised(error, "too_many");
    });

    await check("5 event_closed for draft", async () => {
      const draft = await insertEvent({
        businessId: shopA.businessId,
        title: "Draft gig",
        status: "draft",
        startsAt: inDays(14),
        quantity: 5,
      });
      const { error } = await reserve({
        eventId: draft.eventId,
        typeId: draft.typeId,
        qty: 1,
        phone,
      });
      raised(error, "event_closed");
    });

    await check("5 event_closed for cancelled", async () => {
      const cancelled = await insertEvent({
        businessId: shopA.businessId,
        title: "Cancelled gig",
        status: "cancelled",
        startsAt: inDays(14),
        quantity: 5,
      });
      const { error } = await reserve({
        eventId: cancelled.eventId,
        typeId: cancelled.typeId,
        qty: 1,
        phone,
      });
      raised(error, "event_closed");
    });

    await check("5 event_closed for past", async () => {
      const past = await insertEvent({
        businessId: shopA.businessId,
        title: "Past gig",
        status: "published",
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        quantity: 5,
      });
      const { error } = await reserve({
        eventId: past.eventId,
        typeId: past.typeId,
        qty: 1,
        phone,
      });
      raised(error, "event_closed");
    });

    const transferEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Transfer gig",
      status: "published",
      startsAt: inDays(15),
      quantity: 3,
    });

    await check("6 transfer changes holder, version, count and audit", async () => {
      const { data, error } = await reserve({
        eventId: transferEvent.eventId,
        typeId: transferEvent.typeId,
        qty: 1,
        phone,
        name: "Holder A",
      });
      if (error) throw error;
      const row = rpcRow(data);
      await markPaid(row.ticket_order_id, row.ticket_ids);
      const ticketId = row.ticket_ids[0]!;
      const { data: before } = await admin
        .from("tickets")
        .select("access_token_version, transfer_count, holder_name")
        .eq("id", ticketId)
        .single();
      const { data: version, error: xErr } = await admin.rpc("transfer_ticket", {
        p_ticket_id: ticketId,
        p_to_name: "Holder B",
        p_to_phone: phone2,
        p_to_lang: "en",
      });
      if (xErr) throw xErr;
      const { data: after } = await admin
        .from("tickets")
        .select("access_token_version, transfer_count, holder_name, holder_phone_e164")
        .eq("id", ticketId)
        .single();
      assert(after?.holder_name === "Holder B", `holder ${after?.holder_name}`);
      assert(after?.holder_phone_e164 === phone2, "phone not updated");
      assert(after?.access_token_version === (before?.access_token_version ?? 0) + 1, "version");
      assert(after?.transfer_count === (before?.transfer_count ?? 0) + 1, "count");
      assert(Number(version) === after?.access_token_version, `rpc version ${version}`);
      const { count } = await admin
        .from("ticket_transfers")
        .select("id", { count: "exact", head: true })
        .eq("ticket_id", ticketId);
      assert((count ?? 0) === 1, `audit rows ${count}`);
    });

    await check("6 sixth transfer raises transfer_limit", async () => {
      const { data, error } = await reserve({
        eventId: transferEvent.eventId,
        typeId: transferEvent.typeId,
        qty: 1,
        phone: phone3,
        name: "Limit A",
      });
      if (error) throw error;
      const row = rpcRow(data);
      await markPaid(row.ticket_order_id, row.ticket_ids);
      const ticketId = row.ticket_ids[0]!;
      for (let i = 1; i <= 5; i += 1) {
        const next = await admin.rpc("transfer_ticket", {
          p_ticket_id: ticketId,
          p_to_name: `Limit ${i}`,
          p_to_phone: phoneFromRunId(`events-${tag}-tr`, i),
          p_to_lang: "en",
        });
        if (next.error) throw next.error;
      }
      const sixth = await admin.rpc("transfer_ticket", {
        p_ticket_id: ticketId,
        p_to_name: "Limit 6",
        p_to_phone: phoneFromRunId(`events-${tag}-tr`, 6),
        p_to_lang: "en",
      });
      raised(sixth.error, "transfer_limit");
    });

    await check("6 transfer on checked_in raises not_valid", async () => {
      const door = await insertEvent({
        businessId: shopA.businessId,
        title: "Checked transfer",
        status: "published",
        startsAt: inDays(16),
        quantity: 2,
      });
      const { data, error } = await reserve({
        eventId: door.eventId,
        typeId: door.typeId,
        qty: 1,
        phone,
      });
      if (error) throw error;
      const row = rpcRow(data);
      await markPaid(row.ticket_order_id, row.ticket_ids);
      const { data: ticket } = await admin
        .from("tickets")
        .select("ref")
        .eq("id", row.ticket_ids[0]!)
        .single();
      const checked = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: door.eventId,
        p_ref: ticket?.ref,
        p_user: shopA!.userId,
      });
      if (checked.error) throw checked.error;
      assert(checkInRow(checked.data).result === "ok", "check-in before transfer");
      const xfer = await admin.rpc("transfer_ticket", {
        p_ticket_id: row.ticket_ids[0]!,
        p_to_name: "Late",
        p_to_phone: phone2,
        p_to_lang: "en",
      });
      raised(xfer.error, "not_valid");
    });

    await check("6 transfer after start raises event_closed", async () => {
      const soon = await insertEvent({
        businessId: shopA.businessId,
        title: "Soon gig",
        status: "published",
        startsAt: inDays(2),
        quantity: 2,
      });
      const { data, error } = await reserve({
        eventId: soon.eventId,
        typeId: soon.typeId,
        qty: 1,
        phone,
      });
      if (error) throw error;
      const row = rpcRow(data);
      await markPaid(row.ticket_order_id, row.ticket_ids);
      const { error: pastErr } = await admin
        .from("events")
        .update({ starts_at: new Date(Date.now() - 60_000).toISOString() })
        .eq("id", soon.eventId);
      if (pastErr) throw pastErr;
      const xfer = await admin.rpc("transfer_ticket", {
        p_ticket_id: row.ticket_ids[0]!,
        p_to_name: "After",
        p_to_phone: phone2,
        p_to_lang: "en",
      });
      raised(xfer.error, "event_closed");
    });

    const doorEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Door gig",
      status: "published",
      startsAt: inDays(17),
      quantity: 3,
    });
    let doorRef = "";
    let heldRef = "";

    await check("7 owner check-in ok then already_checked_in", async () => {
      const { data, error } = await reserve({
        eventId: doorEvent.eventId,
        typeId: doorEvent.typeId,
        qty: 1,
        phone,
        name: "Door Guest",
      });
      if (error) throw error;
      const row = rpcRow(data);
      await markPaid(row.ticket_order_id, row.ticket_ids);
      const { data: ticket } = await admin
        .from("tickets")
        .select("ref")
        .eq("id", row.ticket_ids[0]!)
        .single();
      doorRef = ticket?.ref as string;
      const first = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: doorEvent.eventId,
        p_ref: doorRef,
        p_user: shopA!.userId,
      });
      if (first.error) throw first.error;
      const ok = checkInRow(first.data);
      assert(ok.result === "ok", `first ${ok.result}`);
      assert(ok.holder_name === "Door Guest", `name ${ok.holder_name}`);
      const second = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: doorEvent.eventId,
        p_ref: doorRef,
        p_user: shopA!.userId,
      });
      if (second.error) throw second.error;
      assert(checkInRow(second.data).result === "already_checked_in", "second check-in");
    });

    await check("7 other shop owner gets wrong_event_or_business", async () => {
      const other = await shopB!.client.rpc("check_in_ticket_for_event", {
        p_event_id: doorEvent.eventId,
        p_ref: doorRef,
        p_user: shopB!.userId,
      });
      if (other.error) throw other.error;
      assert(
        checkInRow(other.data).result === "wrong_event_or_business",
        `other ${checkInRow(other.data).result}`,
      );
    });

    await check("7 unknown ref gets not_found", async () => {
      const missing = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: doorEvent.eventId,
        p_ref: "TK-FFFFFFFF",
        p_user: shopA!.userId,
      });
      if (missing.error) throw missing.error;
      assert(checkInRow(missing.data).result === "not_found", "unknown ref");
    });

    await check("7 held unpaid ticket gets not_valid", async () => {
      const { data, error } = await reserve({
        eventId: doorEvent.eventId,
        typeId: doorEvent.typeId,
        qty: 1,
        phone: phone2,
      });
      if (error) throw error;
      const row = rpcRow(data);
      const { data: ticket } = await admin
        .from("tickets")
        .select("ref, status")
        .eq("id", row.ticket_ids[0]!)
        .single();
      heldRef = ticket?.ref as string;
      assert(ticket?.status === "held", `status ${ticket?.status}`);
      const held = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: doorEvent.eventId,
        p_ref: heldRef,
        p_user: shopA!.userId,
      });
      if (held.error) throw held.error;
      assert(checkInRow(held.data).result === "not_valid", "held check-in");
    });

    await check("8 second shop cannot SELECT first shop event tables", async () => {
      const tables = ["events", "ticket_types", "ticket_orders", "tickets"] as const;
      for (const table of tables) {
        const { data, error } = await shopB!.client
          .from(table)
          .select("id")
          .eq("business_id", shopA!.businessId);
        if (error) throw new Error(`${table} ${error.message}`);
        assert((data ?? []).length === 0, `${table} leaked ${(data ?? []).length}`);
      }
    });

    await check("8 anon cannot SELECT event tables", async () => {
      const tables = ["events", "ticket_types", "ticket_orders", "tickets"] as const;
      for (const table of tables) {
        const { data, error } = await anon.from(table).select("id").limit(1);
        assert(error || (data ?? []).length === 0, `${table} anon saw rows`);
      }
    });

    await check("8 authenticated cannot DELETE events", async () => {
      const { error } = await shopA!.client.from("events").delete().eq("id", doorEvent.eventId);
      assert(error, "delete succeeded");
      const { data } = await admin.from("events").select("id").eq("id", doorEvent.eventId).maybeSingle();
      assert(data?.id === doorEvent.eventId, "event disappeared");
    });

    await check("9 refundWindow exact cutoff is refundable", async () => {
      const startsAt = new Date("2027-06-01T18:00:00.000Z");
      const deadline = new Date(startsAt.getTime() - 48 * 60 * 60 * 1000);
      const at = refundWindow(startsAt, 48, deadline);
      assert(at.refundable, "exact cutoff should be refundable");
      assert(at.deadline.getTime() === deadline.getTime(), "deadline mismatch");
    });

    await check("9 refundWindow one second after cutoff is not refundable", async () => {
      const startsAt = new Date("2027-06-01T18:00:00.000Z");
      const after = new Date(startsAt.getTime() - 48 * 60 * 60 * 1000 + 1000);
      const result = refundWindow(startsAt, 48, after);
      assert(!result.refundable, "one second after should not be refundable");
    });

    await check("9 refundWindow cutoffHours 0 is never refundable", async () => {
      const startsAt = new Date("2027-06-01T18:00:00.000Z");
      const result = refundWindow(startsAt, 0, new Date("2027-01-01T00:00:00.000Z"));
      assert(!result.refundable, "zero cutoff should never be refundable");
    });

    await check("10 quantity below sold+held is rejected", async () => {
      const qtyEvent = await insertEvent({
        businessId: shopA!.businessId,
        title: "Qty gig",
        status: "published",
        startsAt: inDays(18),
        quantity: 5,
      });
      const { data, error } = await reserve({
        eventId: qtyEvent.eventId,
        typeId: qtyEvent.typeId,
        qty: 2,
        phone,
      });
      if (error) throw error;
      const row = rpcRow(data);
      assert(row.ticket_ids.length === 2, "expected two held tickets");
      const start = new Date(inDays(18));
      const ymd = start.toISOString().slice(0, 10);
      const saved = await saveSellerEvent(shopA!.client, {
        businessId: shopA!.businessId,
        eventId: qtyEvent.eventId,
        draft: {
          title: "Qty gig",
          venue: "Village hall",
          description: "",
          startDate: ymd,
          startTime: "19:00",
          endTime: "",
          ticketTypes: [
            {
              id: qtyEvent.typeId,
              name: "General",
              pricePounds: "15.00",
              quantity: "1",
              maxPerOrder: "6",
            },
          ],
        },
      });
      assert(!saved.ok, "quantity drop was accepted");
      assert(
        !saved.ok && saved.error === eventsCopy("en").quantityBelowSold,
        saved.ok ? "ok" : saved.error,
      );
      const { data: type } = await admin
        .from("ticket_types")
        .select("quantity")
        .eq("id", qtyEvent.typeId)
        .single();
      assert(Number(type?.quantity) === 5, `quantity changed to ${type?.quantity}`);
    });

    const eventA = await insertEvent({
      businessId: shopA.businessId,
      title: "Scope A",
      status: "published",
      startsAt: inDays(19),
      quantity: 8,
    });
    const eventB = await insertEvent({
      businessId: shopA.businessId,
      title: "Scope B",
      status: "published",
      startsAt: inDays(20),
      quantity: 8,
    });
    const cancelledEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Cancelled gig",
      status: "published",
      startsAt: inDays(21),
      quantity: 4,
    });

    await check("11 ticket for event B at event A is wrong_event and stays valid", async () => {
      const ticket = await paidTicket({
        eventId: eventB.eventId,
        typeId: eventB.typeId,
        phone,
        name: "Other Event",
      });
      const result = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (result.error) throw result.error;
      const row = checkInRow(result.data);
      assert(row.result === "wrong_event", `result ${row.result}`);
      assert(row.holder_name === "Other Event", `name ${row.holder_name}`);
      const after = await ticketRow(ticket.id);
      assert(after.status === "valid", `status ${after.status}`);
      assert(after.checked_in_at == null, "checked_in_at set");
    });

    await check("11 cancelled event returns event_cancelled and ticket stays valid", async () => {
      const ticket = await paidTicket({
        eventId: cancelledEvent.eventId,
        typeId: cancelledEvent.typeId,
        phone: phone2,
        name: "Cancel Guest",
      });
      const { error: cancelErr } = await admin
        .from("events")
        .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
        .eq("id", cancelledEvent.eventId);
      if (cancelErr) throw cancelErr;
      const result = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: cancelledEvent.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (result.error) throw result.error;
      assert(checkInRow(result.data).result === "event_cancelled", "cancelled result");
      const after = await ticketRow(ticket.id);
      assert(after.status === "valid", `status ${after.status}`);
    });

    await check("12 old QR after transfer is stale_code; new code and typed ref work", async () => {
      const ticket = await paidTicket({
        eventId: eventA.eventId,
        typeId: eventA.typeId,
        phone: phone3,
        name: "QR Guest",
      });
      const oldPayload = ticketQrPayload(ticket.ref, ticket.version);
      const oldCode = ticketQrCode(ticket.ref, ticket.version);
      assert(oldPayload === `${ticket.ref}.${oldCode}`, "payload shape");
      const xfer = await admin.rpc("transfer_ticket", {
        p_ticket_id: ticket.id,
        p_to_name: "New Holder",
        p_to_phone: phoneFromRunId(`events-${tag}-qr`, 1),
        p_to_lang: "en",
      });
      if (xfer.error) throw xfer.error;
      const afterXfer = await ticketRow(ticket.id);
      assert(Number(afterXfer.access_token_version) === ticket.version + 1, "version bump");
      const stale = await ownerCheckIn({
        supabase: shopA!.client,
        eventId: eventA.eventId,
        userId: shopA!.userId,
        payload: oldPayload,
      });
      assert(stale.result === "stale_code", `stale ${stale.result}`);
      const stillValid = await ticketRow(ticket.id);
      assert(stillValid.status === "valid", `status after stale ${stillValid.status}`);
      const fresh = await ownerCheckIn({
        supabase: shopA!.client,
        eventId: eventA.eventId,
        userId: shopA!.userId,
        payload: ticketQrPayload(ticket.ref, Number(afterXfer.access_token_version)),
      });
      assert(fresh.result === "ok", `fresh ${fresh.result}`);
      const undo = await shopA!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (undo.error) throw undo.error;
      const typed = await ownerCheckIn({
        supabase: shopA!.client,
        eventId: eventA.eventId,
        userId: shopA!.userId,
        payload: ticket.ref,
      });
      assert(typed.result === "ok", `typed ${typed.result}`);
    });

    const doorLinkEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Staff door",
      status: "published",
      startsAt: inDays(22),
      quantity: 6,
    });
    const otherDoorEvent = await insertEvent({
      businessId: shopA.businessId,
      title: "Other door",
      status: "published",
      startsAt: inDays(23),
      quantity: 2,
    });

    await check("13 door_link_version 0 returns door_disabled", async () => {
      const ticket = await paidTicket({
        eventId: doorLinkEvent.eventId,
        typeId: doorLinkEvent.typeId,
        phone,
        name: "Door Off",
      });
      const rpc = await admin.rpc("door_check_in_ticket", {
        p_event_id: doorLinkEvent.eventId,
        p_ref: ticket.ref,
      });
      if (rpc.error) throw rpc.error;
      assert(checkInRow(rpc.data).result === "door_disabled", "rpc door_disabled");
      const after = await ticketRow(ticket.id);
      assert(after.status === "valid", `status ${after.status}`);
    });

    await check("13 door on checks in; old token rejected after rotate", async () => {
      const ticket = await paidTicket({
        eventId: doorLinkEvent.eventId,
        typeId: doorLinkEvent.typeId,
        phone: phone2,
        name: "Door On",
      });
      const { error: onErr } = await shopA!.client
        .from("events")
        .update({ door_link_version: 1 })
        .eq("id", doorLinkEvent.eventId);
      if (onErr) throw onErr;
      const tokenV1 = doorToken(doorLinkEvent.eventId, 1);
      const ok = await doorHttp(
        doorLinkEvent.eventId,
        tokenV1,
        ticket.ref,
        "203.0.113.41",
      );
      assert(ok.status === 200 && ok.json.result === "ok", `door ok ${ok.status} ${ok.json.result}`);
      const { error: rotateErr } = await shopA!.client
        .from("events")
        .update({ door_link_version: 2 })
        .eq("id", doorLinkEvent.eventId);
      if (rotateErr) throw rotateErr;
      const old = await doorHttp(
        doorLinkEvent.eventId,
        tokenV1,
        ticket.ref,
        "203.0.113.42",
      );
      assert(old.status === 403 && old.json.result === "door_disabled", "old token");
    });

    await check("13 other event and other token types are rejected", async () => {
      const { error: onErr } = await shopA!.client
        .from("events")
        .update({ door_link_version: 1 })
        .eq("id", otherDoorEvent.eventId);
      if (onErr) throw onErr;
      const otherToken = doorToken(otherDoorEvent.eventId, 1);
      const current = doorToken(doorLinkEvent.eventId, 2);
      assert(current !== otherToken, "door tokens differ");
      const wrongEvent = await doorHttp(
        otherDoorEvent.eventId,
        current,
        "TK-FFFFFFFF",
        "203.0.113.43",
      );
      assert(wrongEvent.status === 403, `other event ${wrongEvent.status}`);
      const foreign = [
        bookingManageToken(shopA!.slug, "BK-1A2B3C4D"),
        quoteAccessToken(shopA!.slug, "QT-1A2B3C4D"),
        ticketOrderToken(shopA!.slug, "TO-1A2B3C4D"),
        ticketAccessToken(shopA!.slug, "TK-1A2B3C4D", 1),
      ];
      for (const [i, token] of foreign.entries()) {
        const denied = await doorHttp(
          otherDoorEvent.eventId,
          token,
          "TK-FFFFFFFF",
          `203.0.113.${50 + i}`,
        );
        assert(denied.status === 403, `foreign ${i} ${denied.status}`);
      }
    });

    await check("13 door route rate limit triggers", async () => {
      const limitEvent = await insertEvent({
        businessId: shopA!.businessId,
        title: "Rate door",
        status: "published",
        startsAt: inDays(24),
        quantity: 2,
      });
      let limited = false;
      for (let i = 0; i < 6; i += 1) {
        const hit = await doorHttp(
          limitEvent.eventId,
          "not-a-door-token",
          "TK-FFFFFFFF",
          `198.51.100.${10 + i}`,
        );
        if (hit.status === 429) limited = true;
      }
      assert(limited, "door rate limit did not trigger");
    });

    await check("13 authenticated cannot execute door_check_in_ticket or check_in_ticket", async () => {
      const doorDenied = await shopA!.client.rpc("door_check_in_ticket", {
        p_event_id: doorLinkEvent.eventId,
        p_ref: "TK-FFFFFFFF",
      });
      assert(doorDenied.error, "door rpc allowed");
      assert(
        /permission denied|not find the function/i.test(doorDenied.error?.message ?? ""),
        doorDenied.error?.message ?? "no door error",
      );
      const oldDenied = await shopA!.client.rpc("check_in_ticket", {
        p_business_id: shopA!.businessId,
        p_ref: "TK-FFFFFFFF",
        p_user: shopA!.userId,
      });
      assert(oldDenied.error, "old check_in_ticket allowed");
      assert(
        /permission denied|not find the function/i.test(oldDenied.error?.message ?? ""),
        oldDenied.error?.message ?? "no old error",
      );
    });

    await check("13 door API ignores owner session without a token", async () => {
      const ticket = await paidTicket({
        eventId: doorLinkEvent.eventId,
        typeId: doorLinkEvent.typeId,
        phone: phone3,
        name: "No Token",
      });
      const response = await doorCheckInPost(
        new NextRequest(`http://localhost/api/door/${doorLinkEvent.eventId}/check-in`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.60",
            authorization: "Bearer unused-owner-session",
          },
          body: JSON.stringify({ ref: ticket.ref }),
        }),
        { params: Promise.resolve({ eventId: doorLinkEvent.eventId }) },
      );
      const json = (await response.json()) as { result?: string };
      assert(response.status === 403 && json.result === "door_disabled", "owner session accepted");
      const after = await ticketRow(ticket.id);
      assert(after.status === "valid", `status ${after.status}`);
    });

    await check("14 undo restores valid and clears check-in fields", async () => {
      const ticket = await paidTicket({
        eventId: eventA.eventId,
        typeId: eventA.typeId,
        phone,
        name: "Undo Guest",
      });
      const checked = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (checked.error) throw checked.error;
      assert(checkInRow(checked.data).result === "ok", "check-in before undo");
      const undo = await shopA!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (undo.error) throw undo.error;
      assert(checkInRow(undo.data).result === "ok", "undo ok");
      const after = await ticketRow(ticket.id);
      assert(after.status === "valid", `status ${after.status}`);
      assert(after.checked_in_at == null, "checked_in_at");
      assert(after.checked_in_by == null, "checked_in_by");
      assert(after.checked_in_via == null, "checked_in_via");
      const again = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (again.error) throw again.error;
      assert(checkInRow(again.data).result === "ok", "check-in after undo");
    });

    await check("14 undo on a valid ticket is not_checked_in", async () => {
      const ticket = await paidTicket({
        eventId: eventA.eventId,
        typeId: eventA.typeId,
        phone: phone2,
        name: "Still Valid",
      });
      const undo = await shopA!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (undo.error) throw undo.error;
      assert(checkInRow(undo.data).result === "not_checked_in", "not_checked_in");
      const after = await ticketRow(ticket.id);
      assert(after.status === "valid", `status ${after.status}`);
    });

    await check("14 undo wrong_event and other shop denied", async () => {
      const ticket = await paidTicket({
        eventId: eventB.eventId,
        typeId: eventB.typeId,
        phone: phone3,
        name: "Undo Scope",
      });
      const checked = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: eventB.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (checked.error) throw checked.error;
      const wrong = await shopA!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventA.eventId,
        p_ref: ticket.ref,
        p_user: shopA!.userId,
      });
      if (wrong.error) throw wrong.error;
      assert(checkInRow(wrong.data).result === "wrong_event", "undo wrong_event");
      const other = await shopB!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventB.eventId,
        p_ref: ticket.ref,
        p_user: shopB!.userId,
      });
      if (other.error) throw other.error;
      assert(
        checkInRow(other.data).result === "wrong_event_or_business",
        "other shop undo",
      );
      const after = await ticketRow(ticket.id);
      assert(after.status === "checked_in", `status ${after.status}`);
    });

    await check("14 undo never changes a refunded or cancelled ticket", async () => {
      const refunded = await paidTicket({
        eventId: eventA.eventId,
        typeId: eventA.typeId,
        phone,
        name: "Refunded",
      });
      const cancelled = await paidTicket({
        eventId: eventA.eventId,
        typeId: eventA.typeId,
        phone: phone2,
        name: "Cancelled",
      });
      const { error: rErr } = await admin
        .from("tickets")
        .update({ status: "refunded" })
        .eq("id", refunded.id);
      if (rErr) throw rErr;
      const { error: cErr } = await admin
        .from("tickets")
        .update({ status: "cancelled" })
        .eq("id", cancelled.id);
      if (cErr) throw cErr;
      const undoRefunded = await shopA!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventA.eventId,
        p_ref: refunded.ref,
        p_user: shopA!.userId,
      });
      if (undoRefunded.error) throw undoRefunded.error;
      assert(checkInRow(undoRefunded.data).result === "not_checked_in", "refunded undo");
      const undoCancelled = await shopA!.client.rpc("undo_check_in_ticket", {
        p_event_id: eventA.eventId,
        p_ref: cancelled.ref,
        p_user: shopA!.userId,
      });
      if (undoCancelled.error) throw undoCancelled.error;
      assert(checkInRow(undoCancelled.data).result === "not_checked_in", "cancelled undo");
      assert((await ticketRow(refunded.id)).status === "refunded", "refunded changed");
      assert((await ticketRow(cancelled.id)).status === "cancelled", "cancelled changed");
    });

    await check("15 checked_in_via is owner then door", async () => {
      const ownerTicket = await paidTicket({
        eventId: eventA.eventId,
        typeId: eventA.typeId,
        phone: phone3,
        name: "Via Owner",
      });
      const owner = await shopA!.client.rpc("check_in_ticket_for_event", {
        p_event_id: eventA.eventId,
        p_ref: ownerTicket.ref,
        p_user: shopA!.userId,
      });
      if (owner.error) throw owner.error;
      assert((await ticketRow(ownerTicket.id)).checked_in_via === "owner", "via owner");

      const doorTicket = await paidTicket({
        eventId: doorLinkEvent.eventId,
        typeId: doorLinkEvent.typeId,
        phone,
        name: "Via Door",
      });
      const token = doorToken(doorLinkEvent.eventId, 2);
      const door = await doorHttp(
        doorLinkEvent.eventId,
        token,
        doorTicket.ref,
        "203.0.113.70",
      );
      assert(door.json.result === "ok", `door via ${door.json.result}`);
      assert((await ticketRow(doorTicket.id)).checked_in_via === "door", "via door");
    });

    await check("16 parseTicketScan accepts refs and codes, rejects garbage", () => {
      assert(parseTicketScan("TK-1A2B3C4D")?.ref === "TK-1A2B3C4D", "plain");
      assert(parseTicketScan("TK-1A2B3C4D")?.code === null, "plain code");
      assert(parseTicketScan("TK-1A2B3C4D.9f3a6c21")?.code === "9f3a6c21", "ref.code");
      assert(parseTicketScan("tk-1a2b3c4d.9F3A6C21")?.ref === "TK-1A2B3C4D", "lowercase");
      assert(parseTicketScan("  TK-1A2B3C4D.9f3a6c21  ")?.code === "9f3a6c21", "whitespace");
      assert(parseTicketScan("garbage") === null, "garbage");
      assert(parseTicketScan("TK-1A2B3C4D.xyz") === null, "bad code");
      assert(parseTicketScan("") === null, "empty");
    });
  } catch (err) {
    results.push(false);
    bump("0 setup", "failed");
    console.error(`FAIL  setup — ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  } finally {
    if (shopA) {
      await deleteTestBusiness(admin, shopA.businessId, { ownerUserId: shopA.userId }).catch((err) => {
        console.error(`cleanup A: ${err instanceof Error ? err.message : err}`);
      });
    }
    if (shopB) {
      await deleteTestBusiness(admin, shopB.businessId, { ownerUserId: shopB.userId }).catch((err) => {
        console.error(`cleanup B: ${err instanceof Error ? err.message : err}`);
      });
    }
    const { data: leftover } = await admin
      .from("businesses")
      .select("slug")
      .like("slug", `zz-test-events-%-${tag}`);
    if (leftover?.length) {
      results.push(false);
      console.error("FAIL  leftover throwaway shops");
    }
    const { data: herbalAfter } = await admin
      .from("businesses")
      .select("updated_at")
      .eq("slug", PILOT_SLUG)
      .maybeSingle();
    const after = (herbalAfter?.updated_at as string | undefined) ?? null;
    console.log(`herbal updated_at after: ${after}`);
    if (herbalBefore && after && herbalBefore !== after) {
      results.push(false);
      console.error("FAIL  herbal-tisane-shop updated_at changed");
    }
  }

  const passed = results.filter(Boolean).length;
  const failed = results.length - passed;
  for (const key of Object.keys(groups).sort()) {
    const g = groups[key]!;
    console.log(`GROUP ${key} passed=${g.passed} failed=${g.failed} skipped=${g.skipped}`);
  }
  console.log(`TOTAL passed=${passed} failed=${failed} skipped=${skipped}`);
  process.exit(failed ? 1 : 0);
}

void main();
