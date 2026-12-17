/**
 * Jelillow brand ratchet — fails when NEW hex or TradeFlow-name violations appear.
 *
 *   npm run check:brand
 *   node scripts/check-brand.mjs --update-baseline
 *
 * First run (no baseline) writes scripts/brand-baseline.json and exits 0.
 * Later runs fail only if a file's count rises or a new file gains violations.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, relative, dirname, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(root, "src");
const BASELINE_PATH = join(root, "scripts", "brand-baseline.json");
const updateBaseline = process.argv.includes("--update-baseline");

const HEX_RE = /#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})\b/g;
const NAME_RE = /TradeFlow|Tradeflow|TRADEFLOW/g;

/** Internal identifiers / plumbing allowed to keep TradeFlow / tradeflow. */
const NAME_ALLOW_RES = [
  /\bTRADEFLOW_[A-Z0-9_]+\b/,
  /\btradeflow_business_id\b/,
  /\btradeflow_order_ref\b/,
  /\b[Xx]-TradeFlow-Verify\b/,
  /\bx-tradeflow-verify\b/,
  /\btradeflow-cart:/,
  /(?:bg|text|hover:bg|hover:text|from|to|via|border|ring|fill|stroke)-tradeflow-[\w/-]+/,
  /\btradeflow-(?:cta|dashboard|highlight|secondary|tenant)[\w-]*/,
  /brand\/colours\/tradeflow/,
  /tradeflow-colours\.css/,
  /tradeflow-tailwind\.js/,
  /colours\/tradeflow-/,
];

const EXT_RE = /\.(?:ts|tsx|css)$/i;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (EXT_RE.test(name)) out.push(full);
  }
  return out;
}

function toPosix(p) {
  return p.split(sep).join("/");
}

function isHexExempt(relPosix) {
  if (relPosix === "src/lib/brand/accent.ts") return true;
  if (relPosix === "src/app/globals.css") return true;
  if (relPosix === "tailwind.config.js") return true;
  if (relPosix.startsWith("brand/colours/")) return true;
  const base = basename(relPosix).toLowerCase();
  if (base.includes("opengraph") || base.includes("open-graph")) return true;
  if (/(^|\/)og(\/|$)/i.test(relPosix)) return true;
  if (/(^|\/)opengraph(\/|$)/i.test(relPosix)) return true;
  return false;
}

function stripStringsForNameScan(source) {
  // Keep content for hex (hex in strings still counts). For names we scan raw.
  return source;
}

function countHex(source) {
  const matches = source.match(HEX_RE);
  return matches ? matches.length : 0;
}

function isAllowedNameOccurrence(line, matchText) {
  // Prefer whole-line allow when the match is clearly plumbing.
  for (const re of NAME_ALLOW_RES) {
    re.lastIndex = 0;
    if (re.test(line)) {
      // Ensure this allow rule actually covers this match (not a false neighbour).
      if (matchText === "TRADEFLOW" && /\bTRADEFLOW_[A-Z0-9_]+\b/.test(line)) {
        return true;
      }
      if (matchText === "TradeFlow" || matchText === "Tradeflow") {
        if (
          /[Xx]-TradeFlow-Verify/.test(line) ||
          /tradeflow_business_id|tradeflow_order_ref|tradeflow-cart:|tradeflow-colours|tradeflow-tailwind|brand\/colours\/tradeflow|colours\/tradeflow-/.test(
            line,
          ) ||
          /(?:bg|text|hover:bg|hover:text)-tradeflow-/.test(line) ||
          /\btradeflow-(?:cta|dashboard|highlight|secondary|tenant)/.test(line)
        ) {
          return true;
        }
        // Comment / prose "TradeFlow" is NOT allowed (counts toward baseline).
        return false;
      }
      if (matchText === "TRADEFLOW") return /\bTRADEFLOW_/.test(line);
    }
  }
  if (/\bTRADEFLOW_[A-Z0-9_]+\b/.test(line) && matchText === "TRADEFLOW") {
    return true;
  }
  if (
    matchText === "TradeFlow" &&
    /[Xx]-TradeFlow-Verify/.test(line)
  ) {
    return true;
  }
  return false;
}

function countDisallowedNames(source) {
  let count = 0;
  const lines = source.split(/\r?\n/);
  for (const line of lines) {
    NAME_RE.lastIndex = 0;
    let m;
    while ((m = NAME_RE.exec(line)) !== null) {
      if (!isAllowedNameOccurrence(line, m[0])) count += 1;
    }
  }
  return count;
}

function scanFile(absPath) {
  const rel = toPosix(relative(root, absPath));
  const source = readFileSync(absPath, "utf8");
  let n = 0;
  if (!isHexExempt(rel)) n += countHex(source);
  n += countDisallowedNames(stripStringsForNameScan(source));
  return n;
}

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) return null;
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
}

function writeBaseline(files, total) {
  const payload = {
    generatedAt: new Date().toISOString(),
    total,
    files,
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function main() {
  const files = walk(SRC);
  const current = {};
  let total = 0;
  for (const abs of files) {
    const rel = toPosix(relative(root, abs));
    const n = scanFile(abs);
    if (n > 0) {
      current[rel] = n;
      total += n;
    }
  }

  const sorted = Object.entries(current).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  console.log("=== check-brand ===");
  console.log(`files with violations: ${sorted.length}`);
  console.log(`remaining total: ${total}`);
  if (sorted.length) {
    console.log("top files:");
    for (const [file, n] of sorted.slice(0, 10)) {
      console.log(`  ${n}\t${file}`);
    }
  }

  const baseline = loadBaseline();
  if (!baseline || updateBaseline) {
    writeBaseline(current, total);
    console.log(
      updateBaseline
        ? `baseline updated → ${BASELINE_PATH} (total=${total})`
        : `baseline created → ${BASELINE_PATH} (total=${total})`,
    );
    process.exit(0);
  }

  const regressions = [];
  for (const [file, n] of Object.entries(current)) {
    const prev = baseline.files?.[file] ?? 0;
    if (prev === 0 && n > 0) {
      regressions.push(`NEW ${file}: ${n} violation(s)`);
    } else if (n > prev) {
      regressions.push(`UP ${file}: ${prev} → ${n}`);
    }
  }

  if (regressions.length) {
    console.error("\nFAIL — brand ratchet regressions:");
    for (const line of regressions) console.error(`  ${line}`);
    console.error(
      "\nFix the new violations, or run with --update-baseline only after a deliberate cleanup.",
    );
    process.exit(1);
  }

  console.log(`PASS — no new brand violations (baseline total was ${baseline.total})`);
  process.exit(0);
}

main();
