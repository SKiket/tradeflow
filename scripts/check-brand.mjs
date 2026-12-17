/**
 * Jelillow brand ratchet — fails when NEW brand violations appear.
 *
 * Rules:
 *   (a) raw #RGB / #RRGGBB hex outside an allowlist of token/OG files
 *   (b) TradeFlow / Tradeflow / TRADEFLOW outside internal-identifier allowlist
 *   (c) Tailwind default-palette utilities + arbitrary rgb/hsl/… colours in .ts/.tsx
 *   (d) inline style={{…}} colour / banned fontFamily literals in src TSX
 *   (e) every page/error route covered by brand/zones.json; Zone A has data-tf-surface="storefront"
 *   (f) no public/ filename containing "tradeflow"
 *
 *   npm run check:brand
 *   node scripts/check-brand.mjs --update-baseline
 *
 * First run (no baseline) writes scripts/brand-baseline.json and exits 0.
 * Later runs fail only if a file's count rises or a new file gains violations.
 * Hard fails (d–f) always exit 1 regardless of baseline.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, relative, dirname, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(root, "src");
const PUBLIC = join(root, "public");
const ZONES_PATH = join(root, "brand", "zones.json");
const BASELINE_PATH = join(root, "scripts", "brand-baseline.json");
const updateBaseline = process.argv.includes("--update-baseline");

const HEX_RE = /#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})\b/g;
const NAME_RE = /TradeFlow|Tradeflow|TRADEFLOW/g;

const TW_PROPS =
  "bg|text|border|ring|fill|stroke|from|to|via|divide|outline|decoration|placeholder|accent|shadow|caret";
const TW_PALETTES =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const TW_STEPS = "50|100|200|300|400|500|600|700|800|900|950";
const TW_STATUS_PALETTES = new Set(["red", "green", "amber"]);

/** Matches hover:md:dark:bg-red-500/50 etc. */
const TW_PALETTE_RE = new RegExp(
  String.raw`(?:^|[^a-zA-Z0-9_-])((?:[a-z0-9_/-]+:)*(?:${TW_PROPS})-(${TW_PALETTES})-(?:${TW_STEPS})(?:/\d{1,3})?)(?![a-zA-Z0-9_-])`,
  "g",
);

/**
 * Arbitrary colour values: text-[rgb(...)], bg-[hsl(...)], etc.
 * Hex arbitrary (bg-[#abc]) is skipped here — rule (a) already counts the #hex.
 * var(--token) arbitrary values are allowed (brand tokens).
 */
const TW_ARBITRARY_RE = new RegExp(
  String.raw`(?:^|[^a-zA-Z0-9_-])((?:[a-z0-9_/-]+:)*(?:${TW_PROPS})-\[(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch|color)\([^\]\n]*\)\])(?![a-zA-Z0-9_-])`,
  "g",
);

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
const TS_EXT_RE = /\.(?:ts|tsx)$/i;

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
  if (relPosix === "src/lib/brand/constants.ts") return true;
  if (relPosix === "src/app/globals.css") return true;
  if (relPosix === "tailwind.config.js") return true;
  if (relPosix.startsWith("brand/colours/")) return true;
  const base = basename(relPosix).toLowerCase();
  if (base.includes("opengraph") || base.includes("open-graph")) return true;
  if (/(^|\/)og(\/|$)/i.test(relPosix)) return true;
  if (/(^|\/)opengraph(\/|$)/i.test(relPosix)) return true;
  return false;
}

function zoneFor(relPosix) {
  if (relPosix.startsWith("src/app/s/") || relPosix.startsWith("src/app/t/")) {
    return "A";
  }
  return "B";
}

function countHex(source) {
  const matches = source.match(HEX_RE);
  return matches ? matches.length : 0;
}

function isAllowedNameOccurrence(line, matchText) {
  for (const re of NAME_ALLOW_RES) {
    re.lastIndex = 0;
    if (re.test(line)) {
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
        return false;
      }
      if (matchText === "TRADEFLOW") return /\bTRADEFLOW_/.test(line);
    }
  }
  if (/\bTRADEFLOW_[A-Z0-9_]+\b/.test(line) && matchText === "TRADEFLOW") {
    return true;
  }
  if (matchText === "TradeFlow" && /[Xx]-TradeFlow-Verify/.test(line)) {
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

function countTwPalette(source) {
  let palette = 0;
  let status = 0;
  TW_PALETTE_RE.lastIndex = 0;
  let m;
  while ((m = TW_PALETTE_RE.exec(source)) !== null) {
    const colourFamily = m[2];
    if (TW_STATUS_PALETTES.has(colourFamily)) status += 1;
    else palette += 1;
  }
  return { palette, status };
}

function countTwArbitrary(source) {
  const matches = source.match(TW_ARBITRARY_RE);
  return matches ? matches.length : 0;
}

/**
 * @returns {{ total: number, categories: Record<string, number> }}
 */
function scanFile(absPath, relPosix) {
  const source = readFileSync(absPath, "utf8");
  const categories = {
    hex: 0,
    name: 0,
    twPalette: 0,
    statusColours: 0,
    twArbitrary: 0,
  };

  if (!isHexExempt(relPosix)) categories.hex = countHex(source);
  categories.name = countDisallowedNames(source);

  if (TS_EXT_RE.test(absPath)) {
    const tw = countTwPalette(source);
    categories.twPalette = tw.palette;
    categories.statusColours = tw.status;
    categories.twArbitrary = countTwArbitrary(source);
  }

  const total =
    categories.hex +
    categories.name +
    categories.twPalette +
    categories.statusColours +
    categories.twArbitrary;

  return { total, categories };
}

function emptyCategories() {
  return {
    hex: 0,
    name: 0,
    twPalette: 0,
    statusColours: 0,
    twArbitrary: 0,
  };
}

function addCategories(into, add) {
  for (const key of Object.keys(add)) {
    into[key] = (into[key] ?? 0) + add[key];
  }
}

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) return null;
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
}

function writeBaseline(files, total, categories, zones) {
  const payload = {
    generatedAt: new Date().toISOString(),
    total,
    categories,
    zones,
    files,
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

function printBreakdown(categories, zones) {
  console.log("categories:");
  console.log(`  hex:            ${categories.hex}`);
  console.log(`  name:           ${categories.name}`);
  console.log(`  twPalette:      ${categories.twPalette}`);
  console.log(`  statusColours:  ${categories.statusColours}  (red/green/amber — counted; tokens later)`);
  console.log(`  twArbitrary:    ${categories.twArbitrary}`);
  console.log("zones:");
  console.log(
    `  A (seller /s /t): ${zones.A.total}  (twPalette=${zones.A.twPalette}, status=${zones.A.statusColours}, hex=${zones.A.hex}, name=${zones.A.name}, arb=${zones.A.twArbitrary})`,
  );
  console.log(
    `  B (Jelillow):     ${zones.B.total}  (twPalette=${zones.B.twPalette}, status=${zones.B.statusColours}, hex=${zones.B.hex}, name=${zones.B.name}, arb=${zones.B.twArbitrary})`,
  );
}

const NAMED_COLOUR_RE =
  /^(?:aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen)$/i;

const BANNED_FONT_RE =
  /(?:^|,\s*)(?:system-ui|Arial|Helvetica|sans-serif)(?=,|$)/i;
const STYLE_PROP_COLOUR_RE =
  /\b(?:color|background|backgroundColor|borderColor|outlineColor|fill|stroke|caretColor|textDecorationColor|columnRuleColor)\s*:\s*(["'`])([\s\S]*?)\1/g;
const STYLE_PROP_FONT_RE =
  /\bfontFamily\s*:\s*(["'`])([\s\S]*?)\1/g;

function extractStyleBlocks(source) {
  const blocks = [];
  const needle = "style={{";
  let from = 0;
  while (from < source.length) {
    const start = source.indexOf(needle, from);
    if (start === -1) break;
    let i = start + needle.length;
    let depth = 1;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      i += 1;
    }
    blocks.push(source.slice(start + needle.length, i - 1));
    from = i;
  }
  return blocks;
}

function colourLiteralBad(value) {
  const v = value.trim();
  if (!v) return false;
  if (/^var\(--/.test(v)) return false;
  if (/^color-mix\(/i.test(v) && !HEX_RE.test(v) && !/\brgba?\(|\bhsla?\(/i.test(v)) {
    // color-mix with only vars / percentages — allow
    const withoutVars = v.replace(/var\(--[^)]+\)/g, "");
    if (!HEX_RE.test(withoutVars) && !/\brgba?\(|\bhsla?\(/i.test(withoutVars)) {
      return false;
    }
  }
  if (HEX_RE.test(v)) return true;
  if (/\brgba?\(|\bhsla?\(/i.test(v)) return true;
  if (NAMED_COLOUR_RE.test(v)) return true;
  return false;
}

/**
 * Count inline style colour / banned fontFamily string literals in a .tsx file.
 * Identifiers and var(--…) values are allowed. constants.ts is exempt.
 */
function countInlineStyleIssues(source, relPosix) {
  if (relPosix === "src/lib/brand/constants.ts") return 0;
  if (!relPosix.endsWith(".tsx")) return 0;
  let count = 0;
  for (const block of extractStyleBlocks(source)) {
    STYLE_PROP_COLOUR_RE.lastIndex = 0;
    let m;
    while ((m = STYLE_PROP_COLOUR_RE.exec(block)) !== null) {
      if (colourLiteralBad(m[2])) count += 1;
    }
    STYLE_PROP_FONT_RE.lastIndex = 0;
    while ((m = STYLE_PROP_FONT_RE.exec(block)) !== null) {
      if (BANNED_FONT_RE.test(m[2])) count += 1;
    }
  }
  return count;
}

function walkNamed(dir, out = [], filterFn = () => true) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkNamed(full, out, filterFn);
    else if (filterFn(name, full)) out.push(full);
  }
  return out;
}

function filePathToRoute(relPosix) {
  if (relPosix === "src/app/global-error.tsx") return "/global-error";
  let rest = relPosix.replace(/^src\/app\//, "");
  rest = rest.replace(/\/(?:page|not-found|error)\.tsx$/, "");
  rest = rest.replace(/^(?:page|not-found|error)\.tsx$/, "");
  if (!rest) return "/";
  return `/${rest}`;
}

function patternToRegExp(pattern) {
  if (pattern === "/") return /^\/$/;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "§§")
    .replace(/\*/g, "[^/]*")
    .replace(/§§/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function loadZonePatterns() {
  if (!existsSync(ZONES_PATH)) {
    throw new Error(`Missing ${toPosix(relative(root, ZONES_PATH))}`);
  }
  const data = JSON.parse(readFileSync(ZONES_PATH, "utf8"));
  return (data.zones ?? []).map((z) => ({
    pattern: z.pattern,
    zone: z.zone,
    re: patternToRegExp(z.pattern),
  }));
}

function matchZone(route, patterns) {
  // Prefer longer / more specific patterns (more path segments, then longer string).
  const ranked = [...patterns].sort((a, b) => {
    const as = a.pattern.split("/").filter(Boolean).length;
    const bs = b.pattern.split("/").filter(Boolean).length;
    if (bs !== as) return bs - as;
    return b.pattern.length - a.pattern.length;
  });
  for (const p of ranked) {
    if (p.re.test(route)) return p.zone;
  }
  return null;
}

function collectRouteSurfaceSources(absPagePath) {
  const sources = [readFileSync(absPagePath, "utf8")];
  let dir = dirname(absPagePath);
  const appDir = join(root, "src", "app");
  while (dir.startsWith(appDir)) {
    const layout = join(dir, "layout.tsx");
    if (existsSync(layout)) sources.push(readFileSync(layout, "utf8"));
    if (dir === appDir) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return sources;
}

function hasStorefrontSurface(absPagePath) {
  return collectRouteSurfaceSources(absPagePath).some((src) =>
    /data-tf-surface=["']storefront["']/.test(src),
  );
}

function checkRouteZones() {
  const patterns = loadZonePatterns();
  const hardFails = [];
  const routeFiles = walkNamed(join(root, "src", "app"), [], (name) =>
    /^(?:page|not-found|error|global-error)\.tsx$/.test(name),
  );
  for (const abs of routeFiles) {
    const rel = toPosix(relative(root, abs));
    const route = filePathToRoute(rel);
    const zone = matchZone(route, patterns);
    if (!zone) {
      hardFails.push(
        `add this route to brand/zones.json (zone A seller-branded or B Jelillow-branded): ${route} (${rel})`,
      );
      continue;
    }
    if (zone === "A" && !hasStorefrontSurface(abs)) {
      hardFails.push(
        `Zone A route ${route} (${rel}) must set data-tf-surface="storefront" on the page or a parent layout`,
      );
    }
  }
  return hardFails;
}

function checkPublicTradeflowNames() {
  const hardFails = [];
  const files = walkNamed(PUBLIC, [], () => true);
  for (const abs of files) {
    const rel = toPosix(relative(root, abs));
    if (/tradeflow/i.test(basename(abs))) {
      hardFails.push(`public file name contains "tradeflow": ${rel}`);
    }
  }
  return hardFails;
}

function main() {
  const hardFails = [...checkRouteZones(), ...checkPublicTradeflowNames()];

  const paths = walk(SRC);
  const current = {};
  const categories = emptyCategories();
  const zones = {
    A: { ...emptyCategories(), total: 0 },
    B: { ...emptyCategories(), total: 0 },
  };
  let total = 0;

  for (const abs of paths) {
    const rel = toPosix(relative(root, abs));
    const { total: n, categories: fileCats } = scanFile(abs, rel);
    const inline = countInlineStyleIssues(
      readFileSync(abs, "utf8"),
      rel,
    );
    if (inline > 0) {
      hardFails.push(
        `${rel}: ${inline} inline style colour/fontFamily literal(s) — use tokens or src/lib/brand/constants.ts`,
      );
    }
    if (n > 0) {
      current[rel] = n;
      total += n;
      addCategories(categories, fileCats);
      const z = zoneFor(rel);
      addCategories(zones[z], fileCats);
      zones[z].total += n;
    }
  }

  const sorted = Object.entries(current).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  console.log("=== check-brand ===");
  console.log(`files with violations: ${sorted.length}`);
  console.log(`remaining total: ${total}`);
  printBreakdown(categories, zones);
  if (sorted.length) {
    console.log("top files:");
    for (const [file, n] of sorted.slice(0, 10)) {
      console.log(`  ${n}\t${file}`);
    }
  }

  if (hardFails.length) {
    console.error("\nFAIL — brand hard rules:");
    for (const line of hardFails) console.error(`  ${line}`);
    process.exit(1);
  }

  const baseline = loadBaseline();
  if (!baseline || updateBaseline) {
    writeBaseline(current, total, categories, {
      A: zones.A,
      B: zones.B,
    });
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
