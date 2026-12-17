# Jelillow brand pack v1

Jelillow is Copalla’s WhatsApp commerce product. This pack is the source of
truth for colour, type and logo usage in the app.

## Palette

Navy `#1E3B5D`, mint `#3DD6C8`, amber `#F5C518`, off-white `#F7FBFD` — plus
supporting teal / slate / border tokens. Tokens live in
`brand/colours/tradeflow-colours.css` (internal filename kept) and the Tailwind
map in `brand/colours/tradeflow-tailwind.js`. Prefer CSS variables
(`--copalla-*`, `--tf-*`) in app code.

## Fonts

**Syne** for headings, **DM Sans** for body. Loaded in `src/app/layout.tsx`.
Notes in `brand/fonts/tradeflow-typography.md` (filename kept).

## Logos

SVG files live in `public/brand/` (`jelillow-logo-horizontal-primary.svg` on
light, wordmarks on dark). Never type “Jelillow” in Syne as a logo.

## Rules

Hard rules, zones and the check ratchet: **`brand/RULES.md`**. Every UI page
belongs to Zone A (seller storefront / tracking / pay) or Zone B (Jelillow
chrome). Run `npm run check:brand` before committing.
