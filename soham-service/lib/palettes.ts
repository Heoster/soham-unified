/**
 * The four palettes, as data.
 *
 * Aurora is the default: chosen after seeing all four applied to a real message; the
 * supplied palette (Ember) is still here, unchanged, as an option.
 *
 * `app/globals.css` holds the same tokens as CSS variables — that is what actually
 * paints the app — and this file holds the values /themes renders as swatches and
 * uses to remember your choice. Two copies would drift, so the rule is: CSS is the
 * source for painting, this is the source for describing, and both are in the same
 * commit whenever one changes.
 */

export type ThemeId = 'ember' | 'nocturne' | 'aurora' | 'paper';

export interface Palette {
  id: ThemeId;
  name: string;
  note: string;
  /** True for the palette supplied for this build. */
  supplied?: boolean;
  /** True for the palette new visitors get. */
  isDefault?: boolean;
  swatches: Array<{ token: string; hex: string }>;
  dark: boolean;
}

export const PALETTES: Palette[] = [
  {
    id: 'ember',
    name: 'Ember',
    note: 'The supplied palette, exactly as given: warm paper, lime signal, cyan counterpoint, clay accent.',
    supplied: true,
    dark: false,
    swatches: [
      { token: 'background', hex: '#f2ede6' },
      { token: 'foreground', hex: '#454040' },
      { token: 'primary', hex: '#77d920' },
      { token: 'secondary', hex: '#25e0f8' },
      { token: 'accent', hex: '#b46d4a' },
    ],
  },
  {
    id: 'nocturne',
    name: 'Nocturne',
    note: 'The same five hues at night: the lime lifts, the cyan stays cool, the clay warms the edges.',
    dark: true,
    swatches: [
      { token: 'background', hex: '#141613' },
      { token: 'foreground', hex: '#ecebe2' },
      { token: 'primary', hex: '#b8f24a' },
      { token: 'secondary', hex: '#5ee7f5' },
      { token: 'accent', hex: '#e0a07a' },
    ],
  },
  {
    id: 'aurora',
    name: 'Aurora',
    isDefault: true,
    note: "The landing shader's own colours on its own dark ground, so the hero and the app read as one surface.",
    dark: true,
    swatches: [
      { token: 'background', hex: '#0c1819' },
      { token: 'foreground', hex: '#e9f3f0' },
      { token: 'primary', hex: '#a9dd50' },
      { token: 'secondary', hex: '#6bd2d9' },
      { token: 'accent', hex: '#b27c25' },
    ],
  },
  {
    id: 'paper',
    name: 'Paper',
    note: 'The palette flattened to print: no neon, a muted green, a steel teal, ink on cream.',
    dark: false,
    swatches: [
      { token: 'background', hex: '#f4efe6' },
      { token: 'foreground', hex: '#2f2b28' },
      { token: 'primary', hex: '#6b8f2a' },
      { token: 'secondary', hex: '#2f8f96' },
      { token: 'accent', hex: '#b27c25' },
    ],
  },
];

export const DEFAULT_THEME: ThemeId = 'aurora';

/** Stored under this key; read by the theme switcher and by the root layout's script. */
export const THEME_STORAGE_KEY = 'soham-service:theme';

export function isThemeId(value: unknown): value is ThemeId {
  return PALETTES.some(palette => palette.id === value);
}
