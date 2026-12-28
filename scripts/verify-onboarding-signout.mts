/**
 * Onboarding sign-out control. Read-only: no database access.
 *
 *   npx --yes tsx scripts/verify-onboarding-signout.mts
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getPostAuthPath } from "../src/lib/auth/redirect.ts";
import { MESSAGES, t } from "../src/lib/i18n/index.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_MS = 120_000;
const page = readFileSync(resolve(root, "src/app/onboarding/page.tsx"), "utf8");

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

function fakeClient(user: { id: string } | null, business: { id: string } | null) {
  const query = {
    select: () => query,
    eq: () => query,
    is: () => query,
    limit: () => query,
    maybeSingle: async () => ({ data: business }),
  };
  return {
    auth: { getUser: async () => ({ data: { user } }) },
    from: () => query,
  } as unknown as SupabaseClient;
}

async function main() {
  await withCap("a", "sign-out control and copy", () => {
    const button = page.indexOf("<SignOutButton />");
    const wizard = page.indexOf("<OnboardingWizard");
    check("a", "sign-out control rendered above the wizard", button > 0 && button < wizard);
    check("a", "help text uses the i18n key", page.includes('t("onboarding.wrong_account", lang)'));
    const entry = MESSAGES["onboarding.wrong_account"];
    check(
      "a",
      "EN help text",
      entry?.en === "Signed in with the wrong account? Sign out and sign in again." &&
        t("onboarding.wrong_account", "en") === entry.en,
    );
    check(
      "a",
      "FR help text",
      entry?.fr === "Mauvais compte ? Déconnectez-vous puis reconnectez-vous." &&
        t("onboarding.wrong_account", "fr") === entry.fr,
    );
  });

  await withCap("b", "SignOutButton reused", () => {
    check(
      "b",
      "imported from the dashboard file",
      page.includes('import { SignOutButton } from "@/app/dashboard/sign-out-button";'),
    );
    check(
      "b",
      "not duplicated in onboarding",
      !/function\s+SignOutButton|auth\.signOut/.test(page) &&
        (page.match(/<SignOutButton/g) ?? []).length === 1,
    );
  });

  await withCap("c", "redirects unchanged", async () => {
    const owner = { id: "zz-test-owner" };
    const anon = await getPostAuthPath(fakeClient(null, null));
    const withShop = await getPostAuthPath(fakeClient(owner, { id: "zz-test-shop" }));
    const noShop = await getPostAuthPath(fakeClient(owner, null));
    check("c", "no session -> /login", anon === "/login", anon);
    check("c", "owner with a shop -> /dashboard", withShop === "/dashboard", withShop);
    check("c", "user without a shop -> /onboarding", noShop === "/onboarding", noShop);
    check(
      "c",
      "page still applies both redirects",
      page.includes("const destination = await getPostAuthPath(supabase);") &&
        page.includes('if (destination === "/login") redirect("/login");') &&
        /if \(destination === "\/dashboard" && !step && !addingAnother\) \{\s*redirect\("\/dashboard"\);/.test(page),
    );
  });

  console.log("");
  for (const caseId of ["a", "b", "c"]) {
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
