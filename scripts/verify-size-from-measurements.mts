/**
 * Size class from product measurements. Pure functions. No database.
 *
 *   npx --yes tsx scripts/verify-size-from-measurements.mts
 */
import {
  PARCEL_MAX_GRAMS,
  type SizeClass,
} from "../src/lib/orders/delivery-rates.ts";
import { SIZE_CLASS_CM } from "../src/lib/shipping/parcel-dimensions.ts";
import {
  PRESETS,
  productFitsDelivery,
  sizeClassFromMeasurements,
  weightHintFromName,
} from "../src/lib/shipping/size-from-measurements.ts";

const CHECK_MS = 120_000;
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

/** Largest whole mm that still fits a box side after the 10% allowance. */
function maxSideMm(boxCm: string): number {
  const boxMm = Number(boxCm) * 10;
  let side = Math.floor(boxMm / 1.1);
  while (side > 0 && side * 1.1 > boxMm + 1e-6) side -= 1;
  while ((side + 1) * 1.1 <= boxMm + 1e-6) side += 1;
  return side;
}

function boxFit(size: SizeClass) {
  const box = SIZE_CLASS_CM[size];
  const sides = [maxSideMm(box.length), maxSideMm(box.width), maxSideMm(box.height)].sort(
    (a, b) => b - a,
  );
  return {
    lengthMm: sides[0],
    widthMm: sides[1],
    heightMm: sides[2],
    weightGrams: PARCEL_MAX_GRAMS[size],
  };
}

async function main() {
  await withCap("a", "boundaries", () => {
    const letter = boxFit("letter");
    const small = boxFit("small");
    const medium = boxFit("medium");
    const large = boxFit("large");
    check("a", "letter at boundary", sizeClassFromMeasurements(letter) === "letter");
    check(
      "a",
      "letter side over",
      sizeClassFromMeasurements({ ...letter, lengthMm: letter.lengthMm + 1 }) === "small",
    );
    check("a", "small at boundary", sizeClassFromMeasurements(small) === "small");
    check(
      "a",
      "small side over",
      sizeClassFromMeasurements({ ...small, lengthMm: small.lengthMm + 1 }) === "medium",
    );
    check("a", "medium at boundary", sizeClassFromMeasurements(medium) === "medium");
    check(
      "a",
      "medium side over fits no larger courier box",
      sizeClassFromMeasurements({ ...medium, lengthMm: medium.lengthMm + 1 }) === null,
    );
    check("a", "courier letter box", SIZE_CLASS_CM.letter.length === "35.3" && SIZE_CLASS_CM.letter.height === "2.5" && PARCEL_MAX_GRAMS.letter === 750);
    check("a", "courier small box", SIZE_CLASS_CM.small.length === "45" && PARCEL_MAX_GRAMS.small === 2000);
    check("a", "courier medium box", SIZE_CLASS_CM.medium.length === "61" && SIZE_CLASS_CM.medium.width === "46" && PARCEL_MAX_GRAMS.medium === 15000);
    check("a", "courier large box", SIZE_CLASS_CM.large.length === "70" && SIZE_CLASS_CM.large.width === "45" && SIZE_CLASS_CM.large.height === "40" && PARCEL_MAX_GRAMS.large === 15000);
    check("a", "large at boundary", sizeClassFromMeasurements(large) === "large");
    check(
      "a",
      "large side over",
      sizeClassFromMeasurements({ ...large, lengthMm: large.lengthMm + 1 }) === null,
    );
  });

  await withCap("b", "orientation", () => {
    const letter = boxFit("letter");
    const rotated = sizeClassFromMeasurements({
      lengthMm: letter.heightMm,
      widthMm: letter.lengthMm,
      heightMm: letter.widthMm,
      weightGrams: letter.weightGrams,
    });
    check("b", "rotated letter still letter", rotated === "letter", String(rotated));
  });

  await withCap("c", "overweight", () => {
    const letter = boxFit("letter");
    const got = sizeClassFromMeasurements({
      ...letter,
      weightGrams: PARCEL_MAX_GRAMS.letter + 1,
    });
    check("c", "letter weight + 1 becomes small", got === "small", String(got));
    const heavy = sizeClassFromMeasurements({
      ...letter,
      weightGrams: PARCEL_MAX_GRAMS.small + 1,
    });
    check("c", "small max + 1 becomes medium", heavy === "medium", String(heavy));
    const medium = boxFit("medium");
    check("c", "medium at 15000g stays medium", sizeClassFromMeasurements(medium) === "medium");
    check(
      "c",
      "medium max + 1 fits nothing",
      sizeClassFromMeasurements({ ...medium, weightGrams: PARCEL_MAX_GRAMS.medium + 1 }) === null,
    );
  });

  await withCap("d", "nothing fits", () => {
    check(
      "d",
      "too heavy",
      sizeClassFromMeasurements({
        lengthMm: 100,
        widthMm: 80,
        heightMm: 20,
        weightGrams: PARCEL_MAX_GRAMS.large + 1,
      }) === null,
    );
    check(
      "d",
      "too big",
      sizeClassFromMeasurements({
        lengthMm: 2000,
        widthMm: 2000,
        heightMm: 2000,
        weightGrams: 100,
      }) === null,
    );
    check(
      "d",
      "over 15000 g does not fit delivery",
      productFitsDelivery({ weightGrams: 15001 }) === false,
    );
    check(
      "d",
      "too-big measurements do not fit delivery",
      productFitsDelivery({
        lengthMm: 2000,
        widthMm: 2000,
        heightMm: 2000,
        weightGrams: 100,
      }) === false,
    );
  });

  await withCap("e", "name hints", () => {
    const g = weightHintFromName("Everyday tea 100g");
    check("e", "100g", g?.parsedGrams === 100 && g.suggestedGrams === 140, JSON.stringify(g));
    const kg = weightHintFromName("Rice 1.5kg bag");
    check("e", "1.5kg", kg?.parsedGrams === 1500 && kg.suggestedGrams === 1540, JSON.stringify(kg));
    const ml = weightHintFromName("Oil 250ml");
    check("e", "250ml", ml?.parsedGrams === 250 && ml.suggestedGrams === 330, JSON.stringify(ml));
    const litre = weightHintFromName("Juice 0.5l");
    check("e", "0.5l", litre?.parsedGrams === 500 && litre.suggestedGrams === 580, JSON.stringify(litre));
    check("e", "no match", weightHintFromName("Green tea") === null);
  });

  await withCap("f", "presets", () => {
    check("f", "eight presets", PRESETS.length === 8, String(PRESETS.length));
    for (const preset of PRESETS) {
      const got = sizeClassFromMeasurements(preset);
      check("f", preset.id, got !== null, String(got));
    }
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
