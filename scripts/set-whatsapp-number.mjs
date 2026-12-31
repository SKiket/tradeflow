/**
 * Moves the Twilio WhatsApp sandbox number mapping to a target business by
 * slug. Clears it from any other business first (the column has a unique
 * index). Run: node scripts/set-whatsapp-number.mjs [slug]
 * Default slug: PILOT_SLUG from verify-harness.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { PILOT_SLUG } from "./lib/verify-harness.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX_NUMBER = "+14155238886";
const TARGET_SLUG = process.argv[2];
if (!TARGET_SLUG) {
  console.error("Usage: node scripts/set-whatsapp-number.mjs <throwaway-slug>");
  process.exit(1);
}
if (TARGET_SLUG === PILOT_SLUG || TARGET_SLUG.startsWith("herbal")) {
  console.error(`Refusing to map WhatsApp onto ${PILOT_SLUG}`);
  process.exit(1);
}

function loadEnv() {
  const env = {};
  for (const line of readFileSync(resolve(root, ".env.local"), "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    env[t.slice(0, eq)] = t.slice(eq + 1);
  }
  return env;
}

const env = loadEnv();
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function main() {
  const { data: target, error } = await admin
    .from("businesses")
    .select("id, name, slug")
    .eq("slug", TARGET_SLUG)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!target) throw new Error(`No business with slug "${TARGET_SLUG}"`);

  // Clear the number from other throwaway holders only. Never write the pilot.
  const { data: holdersNow } = await admin
    .from("businesses")
    .select("id, name, slug")
    .eq("whatsapp_phone_e164", SANDBOX_NUMBER)
    .neq("id", target.id);
  for (const b of holdersNow ?? []) {
    if (b.slug === PILOT_SLUG || String(b.slug || "").startsWith("herbal")) {
      console.error(`Refusing to clear sandbox number from ${b.slug}`);
      process.exit(1);
    }
  }
  const { data: cleared } = await admin
    .from("businesses")
    .update({ whatsapp_phone_e164: null })
    .eq("whatsapp_phone_e164", SANDBOX_NUMBER)
    .neq("id", target.id)
    .neq("slug", PILOT_SLUG)
    .select("id, name");
  for (const b of cleared ?? []) {
    console.log(`Cleared sandbox number from: ${b.name} (${b.id})`);
  }

  const { error: setError } = await admin
    .from("businesses")
    .update({ whatsapp_phone_e164: SANDBOX_NUMBER })
    .eq("id", target.id);
  if (setError) throw new Error(setError.message);

  console.log(`Set ${SANDBOX_NUMBER} on ${target.name} (${target.id})`);

  // Confirm final state.
  const { data: holders } = await admin
    .from("businesses")
    .select("name, whatsapp_phone_e164")
    .eq("whatsapp_phone_e164", SANDBOX_NUMBER);
  console.log("Now mapped to:", holders?.map((h) => h.name).join(", "));
}

main().catch((err) => {
  console.error("FAILED:", err.message);
  process.exit(1);
});
