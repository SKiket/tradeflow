/**
 * Collection details: ready message, FR copy, tracking card visibility.
 *
 *   npx --yes tsx scripts/verify-collect-details.mts
 */
import { getTemplateDefinition } from "../src/lib/channels/templates/registry.ts";
import {
  collectReadyMessage,
  showCollectDetailsCard,
  type CollectDetails,
} from "../src/lib/orders/collect-details.ts";

const CHECK_MS = 120_000;
const results: Array<{ caseId: string; ok: boolean }> = [];
const skipped: string[] = [];

const ALL: CollectDetails = {
  address: "12 High Street",
  hours: "Mon-Fri 9am-5pm",
  instructions: "Ring the bell",
};
const NONE: CollectDetails = {
  address: null,
  hours: null,
  instructions: null,
};
const ADDRESS_ONLY: CollectDetails = {
  address: "12 High Street",
  hours: null,
  instructions: null,
};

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

async function main() {
  await withCap("a", "message with all details", () => {
    const text = collectReadyMessage("en", "TF-ABC123", ALL);
    check(
      "a",
      "all detail lines",
      text.includes("Good news, your order TF-ABC123 is ready to collect.") &&
        text.includes("Collect from: 12 High Street") &&
        text.includes("Collection hours: Mon-Fri 9am-5pm") &&
        text.includes("Ring the bell") &&
        text.includes("Reply with the day and time you plan to come."),
      text.replace(/\n/g, " | "),
    );
  });

  await withCap("b", "message with none", () => {
    const text = collectReadyMessage("en", "TF-ABC123", NONE);
    check(
      "b",
      "no detail lines",
      !text.includes("Collect from:") &&
        !text.includes("Collection hours:") &&
        text.includes("Reply with the day and time you plan to come."),
      text.replace(/\n/g, " | "),
    );
  });

  await withCap("c", "message with only the address", () => {
    const text = collectReadyMessage("en", "TF-ABC123", ADDRESS_ONLY);
    check(
      "c",
      "address only",
      text.includes("Collect from: 12 High Street") &&
        !text.includes("Collection hours:") &&
        !text.includes("Ring the bell"),
      text.replace(/\n/g, " | "),
    );
  });

  await withCap("d", "FR text", () => {
    const text = collectReadyMessage("fr", "TF-ABC123", ALL);
    check(
      "d",
      "FR ready message",
      text.includes("Bonne nouvelle, votre commande TF-ABC123 est prête à retirer.") &&
        text.includes("Retrait à : 12 High Street") &&
        text.includes("Horaires de retrait : Mon-Fri 9am-5pm") &&
        text.includes("Ring the bell") &&
        text.includes("Répondez avec le jour et l'heure où vous comptez venir."),
      text.replace(/\n/g, " | "),
    );
  });

  await withCap("e", "tracking card visibility", () => {
    check(
      "e",
      "shown only after ready",
      showCollectDetailsCard({
        deliveryMethod: "collect",
        readyForCollectionAt: "2026-12-28T12:00:00.000Z",
        details: ALL,
      }) &&
        !showCollectDetailsCard({
          deliveryMethod: "collect",
          readyForCollectionAt: null,
          details: ALL,
        }),
    );
    check(
      "e",
      "never for delivery orders",
      !showCollectDetailsCard({
        deliveryMethod: "delivery",
        readyForCollectionAt: "2026-12-28T12:00:00.000Z",
        details: ALL,
      }),
    );
  });

  await withCap("f", "template body unchanged", () => {
    const def = getTemplateDefinition("order_ready_for_collection");
    check(
      "f",
      "approved template body unchanged",
      def?.bodies.en ===
        "Good news, your order {{1}} is ready to collect. Reply here to arrange a time." &&
        def?.bodies.fr ===
          "Bonne nouvelle, votre commande {{1}} est prête à retirer. Répondez ici pour convenir d'un horaire.",
    );
  });

  console.log("");
  for (const caseId of ["a", "b", "c", "d", "e", "f"]) {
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
