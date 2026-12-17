# Jelillow brand rules

Every UI surface belongs to **exactly one** zone. Pick the zone before you write markup or styles. Run `npm run check:brand` before committing.

## Zone A — Seller-branded (customer-facing)

**Routes:** `/s/<slug>` (shop, product, checkout) and `/t/<orderRef>` (order tracking / return slip).

**Brand source:** the seller’s `logo_url`, `banner_url`, and `storefront_accent_color` on `businesses`, applied via `tenantAccentStyle()` / `--tenant-accent` / `--tenant-accent-text` from `src/lib/brand/accent.ts`.

**Jelillow presence:** only the small “Powered by Jelillow” footer (`src/components/brand/powered-by.tsx`). Do **not** use Jelillow navy / mint / amber as primary colours in this zone.

## Zone B — Jelillow-branded (everything else)

**Routes / surfaces:** landing `/`, `/login`, `/dashboard/**`, privacy, terms, error and not-found pages, emails, and any other non–Zone A UI.

**Brand pack v1:**

| Role | Hex | Prefer token |
|------|-----|----------------|
| Navy (text, primary buttons) | `#1E3B5D` | `--copalla-navy`, `--tf-bg-hero`, `--tf-text-on-amber` |
| Mint (accents, focus) | `#3DD6C8` | `--copalla-mint`, `--tf-accent-mint`, `--tf-dashboard-accent` |
| Amber (small accents only) | `#F5C518` | `--copalla-amber`, `--tf-cta-bg` |
| Off-white (page background) | `#F7FBFD` | `--copalla-off-white`, `--tf-bg-page` |

**Fonts:** Syne for headings (`--font-heading` / `--font-syne`), DM Sans for body (`--font-dm-sans` / body default). Already loaded in `src/app/layout.tsx` — do not add new font packages.

**Logos:** only SVGs under `public/brand/` (`jelillow-logo-horizontal-primary.svg` on light, `jelillow-wordmark-white.svg` / navy wordmarks on dark). Never type “Jelillow” in Syne as a logo. The horizontal logo already includes “COMMERCE FOR WHATSAPP” — do not repeat that tagline beside it.

## Allowed colour tokens

Define colours in `brand/colours/tradeflow-colours.css` (and the Tailwind map in `brand/colours/tradeflow-tailwind.js`). In app code, reference tokens — do not paste hex.

### `--copalla-*` (palette)

`--copalla-teal`, `--copalla-teal-deep`, `--copalla-teal-pale`, `--copalla-mint`, `--copalla-amber`, `--copalla-orange`, `--copalla-navy`, `--copalla-navy-mid`, `--copalla-navy-deep`, `--copalla-off-white`, `--copalla-slate`, `--copalla-border`, `--copalla-white`, `--copalla-text-primary`, `--copalla-text-secondary`, `--copalla-text-muted`

### `--tf-*` (semantic)

`--tf-bg-page`, `--tf-bg-surface`, `--tf-bg-hero`, `--tf-border`, `--tf-text-primary`, `--tf-text-secondary`, `--tf-text-muted`, `--tf-text-on-navy`, `--tf-text-on-amber`, `--tf-cta-bg`, `--tf-cta-text`, `--tf-cta-hover`, `--tf-secondary-bg`, `--tf-secondary-text`, `--tf-secondary-hover`, `--tf-accent-mint`, `--tf-highlight-bg`, `--tf-dashboard-chrome-bg`, `--tf-dashboard-chrome-text`, `--tf-dashboard-accent`

### Tenant (Zone A)

`--tenant-accent`, `--tenant-accent-text` (set per shop via `tenantAccentStyle()`)

### Tailwind colour keys (from `@config` / `tailwind.config.js`)

`copalla.*` (e.g. `bg-copalla-navy`, `text-copalla-mint`) and `tradeflow.*` semantic aliases (e.g. `bg-tradeflow-cta`, `text-tradeflow-cta-text`, `bg-tradeflow-dashboard-chrome`). Prefer CSS variables in new work when either works.

`src/app/globals.css` also maps shadcn theme slots (`--background`, `--primary`, sidebar tokens, etc.) for chrome; do not invent new hex there outside going through the brand pack.

## Base theme

The shadcn/Tailwind semantic slots in `src/app/globals.css` `:root` (`--background`, `--foreground`, `--primary`, `--muted`, `--border`, `--ring`, `--sidebar*`, `--chart-*`, …) point at Jelillow tokens from `brand/colours/tradeflow-colours.css` via `var(...)` — never raw greyscale oklch. The app is **light-only** (no `.dark` theme block).

Zone B chrome (dashboard, login, landing) inherits navy primary / mint ring / off-white background from `:root`. Zone A wrappers must set `data-tf-surface="storefront"` (and `tenantAccentStyle()` where the shop accent is known) so `--primary` / `--primary-foreground` / `--ring` remapped to `--tenant-accent` / `--tenant-accent-text`. Dashboard keeps `data-tf-surface="dashboard"` for its amber CTA chrome override.

## Hard rules

1. **Never hard-code a hex colour** in `src/` UI code. Use the tokens above. Hex is allowed only in the pack / accent helpers / named brand colour constants (`src/lib/brand/constants.ts`, for places where CSS variables cannot be used such as QR codes and the global error page) / globals theme / Tailwind config / OG image code (see `scripts/check-brand.mjs` allowlist).
2. **Never use “TradeFlow” / “Tradeflow” in visible product copy.** The public name is **Jelillow**. Internal identifiers (`TRADEFLOW_*`, Stripe metadata keys, `X-TradeFlow-Verify`, `tradeflow-cart:`, `tradeflow-*` CSS class names, colour file imports) may remain — see the check-brand allowlist.
3. **No Tailwind default palette colours** (`bg-slate-*`, `text-red-500`, `border-gray-200`, `hover:text-zinc-700`, …) and **no arbitrary colour values** (`bg-[#…]`, `text-[rgb(…)]`, `bg-[hsl(…)]`). Use brand tokens / Tailwind keys `copalla.*` and `tradeflow.*` (or `var(--tenant-accent)` in Zone A) instead. `npm run check:brand` enforces this with a ratchet.
4. **Status colours:** use the six semantic tones (`bg-tradeflow-status-*` / `text-tradeflow-status-*-text` / `border-tradeflow-status-*-border`, backed by `--tf-status-*` in `brand/colours/tradeflow-colours.css`):
   - **success** — completed / paid / delivered / positive outcome
   - **warning** — needs attention / awaiting action (payment, confirmation, refund pending)
   - **danger** — failed / declined / blocking error
   - **info** — in-flight operational state (dispatched, return approved)
   - **progress** — mid-flow / partial (returned, partially refunded)
   - **neutral** — cancelled, expired, idle, or unknown
   Do not use Tailwind default red/green/amber/slate palette classes for status. Success green (`#0F6B38`) and danger red (`#B42318`) exist only as status tokens (not marketing accents).
5. **Logo = SVG files**, not typed wordmarks in Syne.

## Route zone map

`brand/zones.json` maps every App Router page / `not-found` / `error` / `global-error` to zone **A** or **B**. Patterns today: A = `/s/**`, `/t/**`, `/pay/**`; B = `/`, `/login`, `/auth/**`, `/onboarding/**`, `/dashboard/**`, `/global-error`. **Every new page must be added to `brand/zones.json`.** Zone A routes must set `data-tf-surface="storefront"` on the page or a parent layout (enforced by `npm run check:brand`).

## Inline styles

Do not put colour hex / `rgb()` / `hsl()` / CSS named colours, or `fontFamily` values of `system-ui` / `Arial` / `Helvetica` / `sans-serif`, in `style={{…}}` on `.tsx` files. Use tokens (`var(--…)`) or named constants from `src/lib/brand/constants.ts` (exempt). Layout metrics (padding, width, height %) are fine.

## New page checklist

1. Which zone is it — **A** (seller storefront / tracking / pay) or **B** (Jelillow chrome)? Add the route to `brand/zones.json`.
2. Prefer shared components from `src/components/ui` and `src/components/brand`.
3. Zone A: `data-tf-surface="storefront"` + `tenantAccentStyle()` where the shop is known; Zone B: Jelillow tokens only.
4. Run `npm run check:brand` (baseline is zero — any new violation fails; use `--update-baseline` only when deliberately changing the allowlist or packing new debt with intent).
