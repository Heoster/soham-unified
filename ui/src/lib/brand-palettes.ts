/**
 * Ten brand palettes, and the maths that keeps them honest.
 *
 * ── What this is for ────────────────────────────────────────────────────────
 *
 * A colour combination is only a brand if it survives contact with a real
 * screen: a label on a button, muted text on a card, a chart legend on a
 * surface. So each palette here carries **both** halves of the decision:
 *
 *   • a share, in percent, saying how much of a screen each role gets — the
 *     ratio is the identity as much as the hues are;
 *   • the hexes, plus the specific foreground/background pairs that must stay
 *     legible, so `brand-palettes.test.ts` can fail the build if one slips.
 *
 * Shares sum to 100 per palette. They describe a *typical* screen (a chat view,
 * a landing page), not a rule to enforce pixel by pixel.
 */

export type PaletteMode = 'light' | 'dark';

export interface PaletteRole {
  /** What the colour is allowed to be, in the product. */
  role: 'surface' | 'surface-alt' | 'ink' | 'muted' | 'primary' | 'accent' | 'signal';
  hex: string;
  /** Percent of a typical screen. All roles in a palette sum to 100. */
  share: number;
  note: string;
}

export interface ContrastPair {
  label: string;
  fg: string;
  bg: string;
  /** Minimum WCAG ratio this pair must clear (4.5 text, 3 large/graphic). */
  min: number;
}

export interface BrandPalette {
  id: string;
  name: string;
  /** One line a person could repeat without the swatches in front of them. */
  story: string;
  mode: PaletteMode;
  roles: PaletteRole[];
  pairs: ContrastPair[];
}

/* ─── WCAG maths ─────────────────────────────────────────────────────────── */

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.1 contrast ratio between two hex colours. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** The worst pair in a palette, and what it scores — used by the UI and tests. */
export function weakestPair(palette: BrandPalette): { label: string; ratio: number; min: number } {
  return palette.pairs.reduce(
    (worst, pair) => {
      const ratio = contrastRatio(pair.fg, pair.bg);
      const slack = ratio - pair.min;
      return slack < worst.slack ? { label: pair.label, ratio, min: pair.min, slack } : worst;
    },
    { label: '', ratio: Infinity, min: 0, slack: Infinity },
  );
}

/* ─── The palettes ───────────────────────────────────────────────────────── */

export const BRAND_PALETTES: BrandPalette[] = [
  {
    id: 'ember',
    name: 'Ember',
    story: 'The mark itself: three arcs of orange, lime and sky, on warm paper.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#FFFFFF', share: 58, note: 'Page and cards. Pure white so the ink reads as ink.' },
      { role: 'surface-alt', hex: '#FFF3E8', share: 17, note: 'Panels, composer wells, hovered rows.' },
      { role: 'ink', hex: '#1C1207', share: 12, note: 'Body text, headings, icon strokes.' },
      { role: 'primary', hex: '#B8500A', share: 9, note: 'Buttons, links, focus. Deep orange with a white label.' },
      { role: 'accent', hex: '#2C7A9E', share: 3, note: 'Secondary actions, badges, chart series 3.' },
      { role: 'signal', hex: '#6E9A12', share: 1, note: 'Success, live dots, chart series 2.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#1C1207', bg: '#FFFFFF', min: 4.5 },
      { label: 'Muted text on page', fg: '#6B5A4C', bg: '#FFFFFF', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#B8500A', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#2C7A9E', min: 4.5 },
    ],
  },
  {
    id: 'cobalt',
    name: 'Cobalt Press',
    story: 'A printer’s blue: trustworthy, institutional, entirely unshowy.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#FFFFFF', share: 60, note: 'Paper.' },
      { role: 'surface-alt', hex: '#EEF3FF', share: 16, note: 'Sidebar, code blocks, callouts.' },
      { role: 'ink', hex: '#0B1220', share: 12, note: 'Text and rules.' },
      { role: 'primary', hex: '#1D4ED8', share: 8, note: 'Cobalt. Primary action and links.' },
      { role: 'accent', hex: '#0E7490', share: 3, note: 'Teal counterweight for data and tags.' },
      { role: 'signal', hex: '#C2410C', share: 1, note: 'Warnings and the one loud badge per screen.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#0B1220', bg: '#FFFFFF', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#4C5A73', bg: '#EEF3FF', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#1D4ED8', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#0E7490', min: 4.5 },
    ],
  },
  {
    id: 'sage',
    name: 'Sage Studio',
    story: 'Studio green and warm paper — the palette of a well-lit room, not a dashboard.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#FBFCF8', share: 58, note: 'Off-white with the faintest green cast.' },
      { role: 'surface-alt', hex: '#EDF3E6', share: 18, note: 'Cards, inputs, quiet separators.' },
      { role: 'ink', hex: '#16201A', share: 12, note: 'Text.' },
      { role: 'primary', hex: '#2F6B4F', share: 8, note: 'Forest green action.' },
      { role: 'accent', hex: '#92610A', share: 3, note: 'Ochre for emphasis and counts.' },
      { role: 'signal', hex: '#B4232B', share: 1, note: 'Errors only.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#16201A', bg: '#FBFCF8', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#4E5C50', bg: '#EDF3E6', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#2F6B4F', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#92610A', min: 4.5 },
    ],
  },
  {
    id: 'terracotta',
    name: 'Terracotta',
    story: 'Fired clay and sand: warm, handmade, confident enough to leave white behind.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#FFFCF9', share: 60, note: 'Warm paper.' },
      { role: 'surface-alt', hex: '#FBEEE6', share: 16, note: 'Sunken wells, quote blocks.' },
      { role: 'ink', hex: '#26150E', share: 12, note: 'Text — brown-black, never pure black.' },
      { role: 'primary', hex: '#A63F1A', share: 8, note: 'Burnt sienna action.' },
      { role: 'accent', hex: '#0F766E', share: 3, note: 'Deep teal so the warmth does not flatten.' },
      { role: 'signal', hex: '#B45309', share: 1, note: 'Amber for attention states.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#26150E', bg: '#FFFCF9', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#6B5347', bg: '#FBEEE6', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#A63F1A', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#0F766E', min: 4.5 },
    ],
  },
  {
    id: 'graphite',
    name: 'Graphite Lime',
    story: 'Almost monochrome, then one acid green. The palette of a tool, not a brochure.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#F7F8F7', share: 56, note: 'Neutral paper, a shade off white.' },
      { role: 'surface-alt', hex: '#EBEFEC', share: 18, note: 'Panels and separators.' },
      { role: 'ink', hex: '#121412', share: 12, note: 'Text.' },
      { role: 'primary', hex: '#1F2937', share: 10, note: 'Graphite action — the interface is the brand.' },
      { role: 'accent', hex: '#4D7C0F', share: 3, note: 'Lime, darkened to carry text.' },
      { role: 'signal', hex: '#C2410C', share: 1, note: 'The only warm thing on the page.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#121412', bg: '#F7F8F7', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#4B5450', bg: '#EBEFEC', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#1F2937', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#4D7C0F', min: 4.5 },
    ],
  },
  {
    id: 'plum',
    name: 'Plum Press',
    story: 'Aubergine ink and blush paper — editorial, a little literary.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#FDFBFF', share: 60, note: 'Cool paper.' },
      { role: 'surface-alt', hex: '#F5EDFB', share: 15, note: 'Cards and quote panels.' },
      { role: 'ink', hex: '#1E1024', share: 12, note: 'Text.' },
      { role: 'primary', hex: '#6D28D9', share: 9, note: 'Plum action.' },
      { role: 'accent', hex: '#9A3412', share: 3, note: 'Rust, for editorial emphasis.' },
      { role: 'signal', hex: '#0E7490', share: 1, note: 'Info states.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#1E1024', bg: '#FDFBFF', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#584A60', bg: '#F5EDFB', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#6D28D9', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#9A3412', min: 4.5 },
    ],
  },
  {
    id: 'harbor',
    name: 'Harbor',
    story: 'Harbour water and rope: cool, calm, quietly maritime.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#F8FBFC', share: 58, note: 'Sea-fog white.' },
      { role: 'surface-alt', hex: '#E6F2F4', share: 17, note: 'Panels and table stripes.' },
      { role: 'ink', hex: '#0C1B20', share: 12, note: 'Text.' },
      { role: 'primary', hex: '#0E7490', share: 9, note: 'Deep water action.' },
      { role: 'accent', hex: '#B23C0F', share: 3, note: 'Rope orange as the counterweight.' },
      { role: 'signal', hex: '#4338CA', share: 1, note: 'Indigo for links inside body text.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#0C1B20', bg: '#F8FBFC', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#48606A', bg: '#E6F2F4', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#0E7490', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#B23C0F', min: 4.5 },
    ],
  },
  {
    id: 'carbon',
    name: 'Carbon Neon',
    story: 'Night mode as the default: near-black, cyan and acid, for people who live in a terminal.',
    mode: 'dark',
    roles: [
      { role: 'surface', hex: '#0B0D0F', share: 62, note: 'Near-black, warmed a touch so it is not a void.' },
      { role: 'surface-alt', hex: '#15181C', share: 16, note: 'Cards, composer, sidebar.' },
      { role: 'ink', hex: '#F2F5F7', share: 12, note: 'Text — soft white, never #fff.' },
      { role: 'primary', hex: '#22D3EE', share: 6, note: 'Cyan action with a dark label.' },
      { role: 'accent', hex: '#A3E635', share: 3, note: 'Acid lime for live and success.' },
      { role: 'signal', hex: '#FB7185', share: 1, note: 'Errors and destructive confirmations.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#F2F5F7', bg: '#0B0D0F', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#9BA6AE', bg: '#15181C', min: 4.5 },
      { label: 'Dark label on primary', fg: '#062024', bg: '#22D3EE', min: 4.5 },
      { label: 'Dark label on accent', fg: '#12210A', bg: '#A3E635', min: 4.5 },
    ],
  },
  {
    id: 'porcelain',
    name: 'Porcelain',
    story: 'Blue-grey porcelain with one vermilion mark — restrained, expensive, quiet.',
    mode: 'light',
    roles: [
      { role: 'surface', hex: '#FAFBFD', share: 60, note: 'Porcelain white.' },
      { role: 'surface-alt', hex: '#EBF0F7', share: 16, note: 'Panels and dividers.' },
      { role: 'ink', hex: '#0F172A', share: 12, note: 'Slate-navy text.' },
      { role: 'primary', hex: '#2456A6', share: 8, note: 'Ink blue action.' },
      { role: 'accent', hex: '#B91C1C', share: 3, note: 'Vermilion, used sparingly and only for emphasis.' },
      { role: 'signal', hex: '#047857', share: 1, note: 'Emerald for success.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#0F172A', bg: '#FAFBFD', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#4C5A70', bg: '#EBF0F7', min: 4.5 },
      { label: 'White label on primary', fg: '#FFFFFF', bg: '#2456A6', min: 4.5 },
      { label: 'White label on accent', fg: '#FFFFFF', bg: '#B91C1C', min: 4.5 },
    ],
  },
  {
    id: 'midnight',
    name: 'Midnight Ink',
    story: 'GitHub-at-night discipline: graphite surfaces, amber quill, one blue for code.',
    mode: 'dark',
    roles: [
      { role: 'surface', hex: '#0D1117', share: 60, note: 'Graphite page.' },
      { role: 'surface-alt', hex: '#161B22', share: 16, note: 'Cards and code blocks.' },
      { role: 'ink', hex: '#E6EDF3', share: 12, note: 'Text.' },
      { role: 'primary', hex: '#F0A42A', share: 8, note: 'Amber action with a dark label.' },
      { role: 'accent', hex: '#58A6FF', share: 3, note: 'Link blue, also the code accent.' },
      { role: 'signal', hex: '#3FB950', share: 1, note: 'Success green.' },
    ],
    pairs: [
      { label: 'Body text on page', fg: '#E6EDF3', bg: '#0D1117', min: 4.5 },
      { label: 'Muted text on alt panel', fg: '#93A1AF', bg: '#161B22', min: 4.5 },
      { label: 'Dark label on primary', fg: '#1A1206', bg: '#F0A42A', min: 4.5 },
      { label: 'Dark label on accent', fg: '#06121F', bg: '#58A6FF', min: 4.5 },
    ],
  },
];

/** Sum of a palette's shares. Every palette must equal 100. */
export function totalShare(palette: BrandPalette): number {
  return palette.roles.reduce((sum, role) => sum + role.share, 0);
}
