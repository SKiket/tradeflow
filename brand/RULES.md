# Jelillow brand rules

Every UI surface belongs to **exactly one** zone. Pick the zone before you write markup or styles. Run `npm run check:brand` before committing.

## Zone A — Seller-branded (customer-facing)

**Routes:** `/s/<slug>` (shop, product, checkout), `/t/<orderRef>` (order tracking / return slip), and `/pay/**`.

**Brand source:** the seller’s `logo_url`, `banner_url`, and `storefront_accent_color` on `businesses`, applied via `tenantAccentStyle()` / `--tenant-accent` / `--tenant-accent-text` from `src/lib/brand/accent.ts`.

**Default look:** the storefront is Jelillow-branded by default (amber actions, off-white base). A shop with no accent, logo, or banner uses kit amber (`--tenant-accent` defaults to amber). Seller accent / logo / banner override accent and imagery only.

**Checkout** is quieter: navy “pay” submit button (kit exception), minimal decoration. **Tracking** is off-white; mint is reserved for Delivered / money-received states.

**Jelillow presence:** shared `LegalFooter` (`src/components/brand/legal-footer.tsx`) — Powered by Jelillow wordmark, “A Copalla product” / “Un produit Copalla”, legal line, Privacy/Terms. Do **not** use WhatsApp logo / green / phone icon anywhere.

## Zone B — Jelillow-branded (everything else)

**Routes / surfaces:** landing `/`, `/login`, `/dashboard/**`, privacy, terms, error and not-found pages, emails, and any other non–Zone A UI.

**Dashboard** is always Navy Deep (`#122840`) chrome with a mint accent and is **never** customised per seller.

**Brand pack v1:**

| Role | Hex | Prefer token |
|------|-----|----------------|
| Navy (text, outline, focus on light) | `#1E3B5D` | `--copalla-navy`, `--tf-bg-hero`, `--tf-text-on-amber` |
| Mint (dashboard accent, Paid / success fill) | `#3DD6C8` | `--copalla-mint`, `--tf-accent-mint`, `--tf-dashboard-accent` |
| Amber (primary action fill) | `#F5C518` | `--copalla-amber`, `--tf-cta-bg` |
| Amber hover / needs-attention | `#F5A623` | `--copalla-orange`, `--tf-cta-hover` |
| Teal (secondary actions, links) | `#177EA1` | `--copalla-teal`, `--tf-secondary-bg` |
| Off-white (page background) | `#F7FBFD` | `--copalla-off-white`, `--tf-bg-page` |
| Amber wash (awaiting chips / soft tint) | `#FDF3D3` | `--tf-highlight-bg` |

**Fonts:** Syne for headings and the wordmark only (`--font-heading` / `--font-syne`). **Prices and other facts are always DM Sans** (`font-sans`, `tabular-nums`) — never Syne. Body default is DM Sans (`--font-dm-sans`). Already loaded in `src/app/layout.tsx` — do not add new font packages.

**Logos:** only SVGs under `public/brand/` (`jelillow-logo-horizontal-primary.svg` on light, `jelillow-wordmark-white.svg` / navy wordmarks on dark). Never type “Jelillow” in Syne as a logo. The horizontal logo already includes “COMMERCE FOR WHATSAPP” — do not repeat that tagline beside it.

## Components (Dec 2026 kit)

### Buttons (`src/components/ui/button.tsx`)

All sizes are **pill-shaped** (`rounded-full`).

| Variant | Fill / border | Text | Hover |
|---------|---------------|------|-------|
| **default** (primary) | Amber `#F5C518` | Navy `#1E3B5D` — never white on amber | Warm orange `#F5A623` |
| **secondary** | Teal `#177EA1` | White | Teal deep `#0E5F7A` |
| **outline** | Transparent + navy border | Navy | Soft navy wash |
| **link** | — | Teal | Underline |

**Focus rings:** 2px ring + 2px white/page offset. On light surfaces use **navy** (mint alone is ~1.8:1 on white). On dashboard navy chrome use **mint**.

Approximate WCAG contrast (normal text):

| Pair | Ratio (approx.) | AA |
|------|-----------------|----|
| Navy on amber | ~8.2:1 | Pass |
| White on teal | ~4.6:1 | Pass |
| Navy on orange (hover / attention) | ~5.5:1 | Pass |
| White on navy (delivered / outline inverse) | ~12:1 | Pass |
| Navy on amber wash | ~10:1 | Pass |
| Navy on mint fill (Paid) | ~4.7:1 | Pass |
| Navy ring on off-white | ~8:1 | Pass |
| Mint ring on navy-deep chrome | ~7:1 | Pass |

Amber is a **fill**, never a text colour on white. Prefer the shared `Button` — do not reintroduce navy-filled “primary” CTAs on light Zone B pages (landing Sign in, login Send magic link, dashboard banners → amber pills).

### Order-status chips

Small uppercase bold pills (`text-[11px] font-bold uppercase tracking-wide rounded-full`). Mapping in `src/lib/orders/display.ts` / `StatusBadge`:

| Kit tone | Tokens | Statuses |
|----------|--------|----------|
| Awaiting payment | Amber wash + navy text | `PENDING_CONFIRMATION`, `AWAITING_PAYMENT` |
| Paid | Mint fill + navy text | `PAID` |
| Dispatched | Teal fill + white text | `DISPATCHED`, `RETURN_APPROVED`, `RETURNED` |
| Delivered | Navy fill + white text | `DELIVERED` |
| Needs attention | Orange fill + navy text | `RETURN_REQUESTED`, `REFUND_PENDING`, `PARTIALLY_REFUNDED` |
| Refunded | Teal-pale wash + teal-deep text | `REFUNDED` |
| Danger | Red wash + red text (not in pack) | `PAYMENT_FAILED`, `RETURN_DECLINED` |
| Neutral | Off-white + secondary text | `EXPIRED`, `CANCELLED`, `PENDING` |

Mint is reserved for **money received** and things completed. Soft success notices use mint wash + navy text (not green).

### Footers

Landing (navy band), storefront, tracking, pay, and legal pages use `LegalFooter`: Powered by Jelillow (or white wordmark on navy), “A Copalla product” / “Un produit Copalla”, Copalla Ltd legal line (company 16907831, 27 Old Gloucester Street, London WC1N 3AX, support@copalla.com), Privacy/Terms.

## Allowed colour tokens

Define colours in `brand/colours/tradeflow-colours.css` (and the Tailwind map in `brand/colours/tradeflow-tailwind.js`). In app code, reference tokens — do not paste hex.

### `--copalla-*` (palette)

`--copalla-teal`, `--copalla-teal-deep`, `--copalla-teal-pale`, `--copalla-mint`, `--copalla-amber`, `--copalla-orange`, `--copalla-navy`, `--copalla-navy-mid`, `--copalla-navy-deep`, `--copalla-off-white`, `--copalla-slate`, `--copalla-border`, `--copalla-white`, `--copalla-text-primary`, `--copalla-text-secondary`, `--copalla-text-muted`

### `--tf-*` (semantic)

`--tf-bg-page`, `--tf-bg-surface`, `--tf-bg-hero`, `--tf-border`, `--tf-text-primary`, `--tf-text-secondary`, `--tf-text-muted`, `--tf-text-on-navy`, `--tf-text-on-amber`, `--tf-cta-bg`, `--tf-cta-text`, `--tf-cta-hover`, `--tf-secondary-bg`, `--tf-secondary-text`, `--tf-secondary-hover`, `--tf-accent-mint`, `--tf-highlight-bg`, `--tf-dashboard-chrome-bg`, `--tf-dashboard-chrome-text`, `--tf-dashboard-accent`

### Tenant (Zone A)

`--tenant-accent`, `--tenant-accent-text` (set per shop via `tenantAccentStyle()`; default amber)

### Tailwind colour keys (from `@config` / `tailwind.config.js`)

`copalla.*` and `tradeflow.*` semantic aliases. Prefer CSS variables in new work when either works.

`src/app/globals.css` maps shadcn theme slots (`--background`, `--primary` = amber, `--secondary` = teal, `--ring` = navy on light / mint on dashboard, …) for chrome; do not invent new hex there outside going through the brand pack. Because `--primary` is a fill colour, do not use `text-primary` / `border-primary` / `ring-primary` / `bg-primary/10` as accents on white — use navy or teal tokens instead.

## Base theme

The shadcn/Tailwind semantic slots in `src/app/globals.css` `:root` point at Jelillow tokens via `var(...)` — never raw greyscale oklch. The app is **light-only** (no `.dark` theme block).

Zone A wrappers must set `data-tf-surface="storefront"` (and `tenantAccentStyle()` where the shop accent is known) so `--primary` / `--primary-foreground` / `--ring` remapped to `--tenant-accent` / `--tenant-accent-text`. Dashboard keeps `data-tf-surface="dashboard"` for CTA chrome + mint focus ring.

## Hard rules

1. **Never hard-code a hex colour** in `src/` UI code. Use the tokens above. Hex is allowed only in the pack / accent helpers / named brand colour constants (`src/lib/brand/constants.ts`, for places where CSS variables cannot be used such as QR codes and the global error page) / globals theme / Tailwind config / OG image code (see `scripts/check-brand.mjs` allowlist).
2. **Never use “TradeFlow” / “Tradeflow” in visible product copy.** The public name is **Jelillow**. Internal identifiers (`TRADEFLOW_*`, Stripe metadata keys, `X-TradeFlow-Verify`, `tradeflow-cart:`, `tradeflow-*` CSS class names, colour file imports) may remain — see the check-brand allowlist.
3. **No Tailwind default palette colours** (`bg-slate-*`, `text-red-500`, `border-gray-200`, `hover:text-zinc-700`, …) and **no arbitrary colour values** (`bg-[#…]`, `text-[rgb(…)]`, `bg-[hsl(…)]`). Use brand tokens / Tailwind keys `copalla.*` and `tradeflow.*` (or `var(--tenant-accent)` in Zone A) instead. `npm run check:brand` enforces this with a ratchet.
4. **Status colours:** use semantic tones (`bg-tradeflow-status-*` / `text-tradeflow-status-*-text` / `border-tradeflow-status-*-border`, backed by `--tf-status-*`):
   - **success** — mint wash + navy text (soft notices; no pack green)
   - **paid** — solid mint + navy (money received)
   - **warning** — amber wash + navy (awaiting payment / confirmation)
   - **attention** — orange fill + navy (needs attention)
   - **danger** — red wash + red text (pack has no error colour; red kept for errors only)
   - **info** — teal fill + white (dispatched / in-flight)
   - **delivered** — navy fill + white
   - **refunded** — teal-pale + teal-deep
   - **progress** — mint wash + navy (partial / mid-flow)
   - **neutral** — cancelled, expired, idle, or unknown
   Do not use Tailwind default red/green/amber/slate palette classes for status. Positive deltas keep their “+” sign; success text/markers use navy/teal with a mint marker — never green.
5. **Logo = SVG files**, not typed wordmarks in Syne.
6. **Prices / facts = DM Sans** (`font-sans tabular-nums`), never Syne / `font-heading`.

## Route zone map

`brand/zones.json` maps every App Router page / `not-found` / `error` / `global-error` to zone **A** or **B**. Patterns today: A = `/s/**`, `/t/**`, `/pay/**`; B = `/`, `/login`, `/auth/**`, `/onboarding/**`, `/dashboard/**`, `/global-error`. **Every new page must be added to `brand/zones.json`.** Zone A routes must set `data-tf-surface="storefront"` on the page or a parent layout (enforced by `npm run check:brand`).

## Inline styles

Do not put colour hex / `rgb()` / `hsl()` / CSS named colours, or `fontFamily` values of `system-ui` / `Arial` / `Helvetica` / `sans-serif`, in `style={{…}}` on `.tsx` files. Use tokens (`var(--…)`) or named constants from `src/lib/brand/constants.ts` (exempt). Layout metrics (padding, width, height %) are fine.

## New page checklist

1. Which zone is it — **A** (seller storefront / tracking / pay) or **B** (Jelillow chrome)? Add the route to `brand/zones.json`.
2. Prefer shared components from `src/components/ui` and `src/components/brand` (especially `Button` and `LegalFooter`).
3. Zone A: `data-tf-surface="storefront"` + `tenantAccentStyle()` where the shop is known; Zone B: Jelillow tokens only.
4. Run `npm run check:brand` (baseline is zero — any new violation fails; use `--update-baseline` only when deliberately changing the allowlist or packing new debt with intent).
