# Brand palettes

Two things in one document: **what the old interface was actually painted with,
in percentages**, and **ten complete colour systems** that could replace it —
each with its own share spread, its own story, and every legibility pair asserted
in code (`ui/src/lib/brand-palettes.test.ts`).

The hexes and shares live in `ui/src/lib/brand-palettes.ts`; the ratios below are
computed from them, and `brand-palettes.test.ts` fails the build if any pair
drops under its floor.

---

## 0. Which palette the app runs on

The interface is painted with **the palette measured in section 1** — the blue
(`#2A6DF4`, `hsl(220 90% 56%)`) and violet (`#7C3BED`, `hsl(262 83% 58%)`) that
`ui/src/app/globals.css` has always used, restored after a short-lived repaint in
the mark's orange/lime/sky.

Two separate things, deliberately:

| | Colour | Where |
|---|---|---|
| **The mark** | orange `#FF7A00`, lime `#A8E400`, sky `#75C6DD` | `soham-mark.tsx`, the handwritten ink, `pdf-export.ts` — the identity |
| **The interface** | blue `220 90% 56%`, violet `262 83% 58%` | `--primary`, `--accent`, `--ring`, `--brand-violet`, the chart series, the sidebar |

A logo does not owe a UI its palette. Three saturated arcs behind white text
would have cost legibility on every button and every label, which is what the
repaint had to work around by deepening the orange until it stopped looking like
the mark anyway. The ten systems in section 2 remain the alternatives if the
interface is ever repainted on purpose — each one is measured, not proposed.

## 1. The old UI, by weight

Read this as *share of a typical screen*, with the source measurement underneath.

| Role | Colour | Screen share | What it painted |
|---|---|---|---|
| Neutral surfaces | `#FFFFFF` page + `#F1F5F9` panels | **72%** | page, cards, sidebar, inputs, table rows |
| Neutral ink & rules | `#0F1729` text, `#52637A` muted, `#94A3B8` borders | **17%** | all body text, captions, dividers, icons |
| Primary blue | `#2A6DF4` (hsl 220 90% 56%) | **7%** | buttons, links, focus rings, chart series 1 |
| Violet | `#7C3BED` (hsl 262 83% 58%) | **3%** | gradient partner on buttons, login glow, text gradient |
| Status & data | `#F04242`, `#26BAA4`, `#E92063`, `#FAD957`, `#9B27B0` | **1%** | errors, charts 2–5, live dots |

Dark theme kept the same proportions with `#0E1425` background, `#161E31` cards,
`#4186F6` primary and `#8E54F2` violet.

### The evidence (measured, not estimated)

Every colour utility in `ui/src` — 2,851 of them, excluding tests — grouped by the
token it resolves to:

| Group | Usages | Share of usages |
|---|---:|---:|
| Neutral text (`text-foreground`, `text-muted-foreground`, …) | 925 | 32.4% |
| Neutral surfaces (`bg-background`, `bg-card`, `bg-muted`, …) | 573 | 20.1% |
| Primary (`bg-primary`, `text-primary`, `ring-primary`, …) | 474 | 16.6% |
| Status & data (all Tailwind hues + chart tokens) | 391 | 13.7% |
| Neutral borders (`border-*`, `ring-*`, `bg-border`) | 379 | 13.3% |
| Destructive | 76 | 2.7% |
| Accent | 33 | 1.2% |

Usage counts over-weight text (every paragraph is one) while screen area
over-weights surfaces (one background covers a thousand words), which is why the
two tables disagree and why both are here. The first table is the honest answer to
"what does it look like"; the second is the answer to "what is it made of".

### Why it read as generic

1. **Blue at 220° with a violet gradient is the default SaaS palette.** Nothing in
   it came from the mark, which is orange, lime and sky.
2. **The accent was decorative.** `--accent: hsl(210 100% 56%)` — a brighter blue —
   so "accent" meant "more primary", and the interface had one note at two volumes.
3. **Four pairs failed WCAG AA:**

| Pair | Ratio | Verdict |
|---|---:|---|
| White label on accent `#1F8FFF` | **3.27** | fails (needs 4.5) |
| White label on teal `#26BAA4` | **2.43** | fails badly — chart series 4 |
| White label on destructive `#F04242` | **3.77** | fails |
| White label on primary `#2A6DF4` | **4.57** | passes by 0.07 — no room for a tinted hover |

That last row is the quiet one: a hover overlay of 6% black drops `#2A6DF4` under
4.5, which is exactly how a "legible" button becomes a failing one after a CSS
tweak nobody re-measured.

---

## 2. Ten palettes

Every one: six roles, shares summing to 100, dominated by a surface, and each
documented pair ≥ 4.5:1. The percentages are the identity — **two palettes with
the same hexes and different spreads are different brands.**

### Ember — *light*

The mark itself: three arcs of orange, lime and sky, on warm paper.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#FFFFFF` | 58% | Page and cards. Pure white so the ink reads as ink. |
| `surface-alt` | `#FFF3E8` | 17% | Panels, composer wells, hovered rows. |
| `ink` | `#1C1207` | 12% | Body text, headings, icon strokes. |
| `primary` | `#B8500A` | 9% | Buttons, links, focus. Deep orange with a white label. |
| `accent` | `#2C7A9E` | 3% | Secondary actions, badges, chart series 3. |
| `signal` | `#6E9A12` | 1% | Success, live dots, chart series 2. |

Accent weight (primary + accent + signal): **13%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#1C1207` on `#FFFFFF`) | **18.44** | 4.5 |
| Muted text on page (`#6B5A4C` on `#FFFFFF`) | **6.58** | 4.5 |
| White label on primary (`#FFFFFF` on `#B8500A`) | **5.01** | 4.5 |
| White label on accent (`#FFFFFF` on `#2C7A9E`) | **4.79** | 4.5 |

### Cobalt Press — *light*

A printer’s blue: trustworthy, institutional, entirely unshowy.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#FFFFFF` | 60% | Paper. |
| `surface-alt` | `#EEF3FF` | 16% | Sidebar, code blocks, callouts. |
| `ink` | `#0B1220` | 12% | Text and rules. |
| `primary` | `#1D4ED8` | 8% | Cobalt. Primary action and links. |
| `accent` | `#0E7490` | 3% | Teal counterweight for data and tags. |
| `signal` | `#C2410C` | 1% | Warnings and the one loud badge per screen. |

Accent weight (primary + accent + signal): **12%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#0B1220` on `#FFFFFF`) | **18.72** | 4.5 |
| Muted text on alt panel (`#4C5A73` on `#EEF3FF`) | **6.26** | 4.5 |
| White label on primary (`#FFFFFF` on `#1D4ED8`) | **6.70** | 4.5 |
| White label on accent (`#FFFFFF` on `#0E7490`) | **5.36** | 4.5 |

### Sage Studio — *light*

Studio green and warm paper — the palette of a well-lit room, not a dashboard.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#FBFCF8` | 58% | Off-white with the faintest green cast. |
| `surface-alt` | `#EDF3E6` | 18% | Cards, inputs, quiet separators. |
| `ink` | `#16201A` | 12% | Text. |
| `primary` | `#2F6B4F` | 8% | Forest green action. |
| `accent` | `#92610A` | 3% | Ochre for emphasis and counts. |
| `signal` | `#B4232B` | 1% | Errors only. |

Accent weight (primary + accent + signal): **12%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#16201A` on `#FBFCF8`) | **16.23** | 4.5 |
| Muted text on alt panel (`#4E5C50` on `#EDF3E6`) | **6.25** | 4.5 |
| White label on primary (`#FFFFFF` on `#2F6B4F`) | **6.29** | 4.5 |
| White label on accent (`#FFFFFF` on `#92610A`) | **5.33** | 4.5 |

### Terracotta — *light*

Fired clay and sand: warm, handmade, confident enough to leave white behind.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#FFFCF9` | 60% | Warm paper. |
| `surface-alt` | `#FBEEE6` | 16% | Sunken wells, quote blocks. |
| `ink` | `#26150E` | 12% | Text — brown-black, never pure black. |
| `primary` | `#A63F1A` | 8% | Burnt sienna action. |
| `accent` | `#0F766E` | 3% | Deep teal so the warmth does not flatten. |
| `signal` | `#B45309` | 1% | Amber for attention states. |

Accent weight (primary + accent + signal): **12%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#26150E` on `#FFFCF9`) | **17.18** | 4.5 |
| Muted text on alt panel (`#6B5347` on `#FBEEE6`) | **6.26** | 4.5 |
| White label on primary (`#FFFFFF` on `#A63F1A`) | **6.27** | 4.5 |
| White label on accent (`#FFFFFF` on `#0F766E`) | **5.47** | 4.5 |

### Graphite Lime — *light*

Almost monochrome, then one acid green. The palette of a tool, not a brochure.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#F7F8F7` | 56% | Neutral paper, a shade off white. |
| `surface-alt` | `#EBEFEC` | 18% | Panels and separators. |
| `ink` | `#121412` | 12% | Text. |
| `primary` | `#1F2937` | 10% | Graphite action — the interface is the brand. |
| `accent` | `#4D7C0F` | 3% | Lime, darkened to carry text. |
| `signal` | `#C2410C` | 1% | The only warm thing on the page. |

Accent weight (primary + accent + signal): **14%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#121412` on `#F7F8F7`) | **17.39** | 4.5 |
| Muted text on alt panel (`#4B5450` on `#EBEFEC`) | **6.74** | 4.5 |
| White label on primary (`#FFFFFF` on `#1F2937`) | **14.68** | 4.5 |
| White label on accent (`#FFFFFF` on `#4D7C0F`) | **4.99** | 4.5 |

### Plum Press — *light*

Aubergine ink and blush paper — editorial, a little literary.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#FDFBFF` | 60% | Cool paper. |
| `surface-alt` | `#F5EDFB` | 15% | Cards and quote panels. |
| `ink` | `#1E1024` | 12% | Text. |
| `primary` | `#6D28D9` | 9% | Plum action. |
| `accent` | `#9A3412` | 3% | Rust, for editorial emphasis. |
| `signal` | `#0E7490` | 1% | Info states. |

Accent weight (primary + accent + signal): **13%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#1E1024` on `#FDFBFF`) | **17.68** | 4.5 |
| Muted text on alt panel (`#584A60` on `#F5EDFB`) | **7.17** | 4.5 |
| White label on primary (`#FFFFFF` on `#6D28D9`) | **7.10** | 4.5 |
| White label on accent (`#FFFFFF` on `#9A3412`) | **7.31** | 4.5 |

### Harbor — *light*

Harbour water and rope: cool, calm, quietly maritime.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#F8FBFC` | 58% | Sea-fog white. |
| `surface-alt` | `#E6F2F4` | 17% | Panels and table stripes. |
| `ink` | `#0C1B20` | 12% | Text. |
| `primary` | `#0E7490` | 9% | Deep water action. |
| `accent` | `#B23C0F` | 3% | Rope orange as the counterweight. |
| `signal` | `#4338CA` | 1% | Indigo for links inside body text. |

Accent weight (primary + accent + signal): **13%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#0C1B20` on `#F8FBFC`) | **16.92** | 4.5 |
| Muted text on alt panel (`#48606A` on `#E6F2F4`) | **5.82** | 4.5 |
| White label on primary (`#FFFFFF` on `#0E7490`) | **5.36** | 4.5 |
| White label on accent (`#FFFFFF` on `#B23C0F`) | **5.92** | 4.5 |

### Carbon Neon — *dark*

Night mode as the default: near-black, cyan and acid, for people who live in a terminal.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#0B0D0F` | 62% | Near-black, warmed a touch so it is not a void. |
| `surface-alt` | `#15181C` | 16% | Cards, composer, sidebar. |
| `ink` | `#F2F5F7` | 12% | Text — soft white, never #fff. |
| `primary` | `#22D3EE` | 6% | Cyan action with a dark label. |
| `accent` | `#A3E635` | 3% | Acid lime for live and success. |
| `signal` | `#FB7185` | 1% | Errors and destructive confirmations. |

Accent weight (primary + accent + signal): **10%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#F2F5F7` on `#0B0D0F`) | **17.78** | 4.5 |
| Muted text on alt panel (`#9BA6AE` on `#15181C`) | **7.17** | 4.5 |
| Dark label on primary (`#062024` on `#22D3EE`) | **9.37** | 4.5 |
| Dark label on accent (`#12210A` on `#A3E635`) | **11.16** | 4.5 |

### Porcelain — *light*

Blue-grey porcelain with one vermilion mark — restrained, expensive, quiet.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#FAFBFD` | 60% | Porcelain white. |
| `surface-alt` | `#EBF0F7` | 16% | Panels and dividers. |
| `ink` | `#0F172A` | 12% | Slate-navy text. |
| `primary` | `#2456A6` | 8% | Ink blue action. |
| `accent` | `#B91C1C` | 3% | Vermilion, used sparingly and only for emphasis. |
| `signal` | `#047857` | 1% | Emerald for success. |

Accent weight (primary + accent + signal): **12%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#0F172A` on `#FAFBFD`) | **17.24** | 4.5 |
| Muted text on alt panel (`#4C5A70` on `#EBF0F7`) | **6.11** | 4.5 |
| White label on primary (`#FFFFFF` on `#2456A6`) | **7.10** | 4.5 |
| White label on accent (`#FFFFFF` on `#B91C1C`) | **6.47** | 4.5 |

### Midnight Ink — *dark*

GitHub-at-night discipline: graphite surfaces, amber quill, one blue for code.

| Role | Hex | Share | Notes |
|---|---|---:|---|
| `surface` | `#0D1117` | 60% | Graphite page. |
| `surface-alt` | `#161B22` | 16% | Cards and code blocks. |
| `ink` | `#E6EDF3` | 12% | Text. |
| `primary` | `#F0A42A` | 8% | Amber action with a dark label. |
| `accent` | `#58A6FF` | 3% | Link blue, also the code accent. |
| `signal` | `#3FB950` | 1% | Success green. |

Accent weight (primary + accent + signal): **12%**.

| Pair | Ratio | Floor |
|---|---:|---:|
| Body text on page (`#E6EDF3` on `#0D1117`) | **16.02** | 4.5 |
| Muted text on alt panel (`#93A1AF` on `#161B22`) | **6.55** | 4.5 |
| Dark label on primary (`#1A1206` on `#F0A42A`) | **8.87** | 4.5 |
| Dark label on accent (`#06121F` on `#58A6FF`) | **7.46** | 4.5 |

---

## 3. How to apply one

The app reads colours from tokens in `ui/src/app/globals.css`, so a palette is a
token file, not a refactor:

```css
:root {
  --background: 0 0% 100%;        /* surface      */
  --card: 0 0% 100%;              /* surface      */
  --secondary: 76 58% 95%;        /* surface-alt  */
  --foreground: 24 40% 7%;        /* ink          */
  --muted-foreground: 27 12% 36%; /* muted        */
  --primary: 24 88% 38%;          /* primary      */
  --primary-foreground: 0 0% 100%;
  --accent: 194 68% 93%;          /* accent tint  */
  --accent-foreground: 198 60% 20%;
  --ring: 29 100% 50%;
}
```

Three rules that keep a palette honest once it is in the app:

1. **A surface or an ink, never a shout.** If a new colour wants more than a third
   of the screen, it is a theme, not an accent.
2. **Text colours are measured, not eyeballed.** Add the pair to
   `BRAND_PALETTES[].pairs` and let the test do the arithmetic.
3. **Dark mode is designed, not inverted.** Carbon Neon and Midnight Ink show the
   shape of it: the ink becomes the surface, the accent survives, and the label on
   a bright action goes dark instead of white.
