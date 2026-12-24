import type { Config } from 'tailwindcss';

/**
 * Colours are CSS variables, not hex values, for one reason: the palette is a
 * choice, made on /themes. Every theme writes the same eleven tokens under a
 * different `data-theme`, so switching is one attribute on <html> and no rebuild.
 */
const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'rgb(var(--bg) / <alpha-value>)',
        surface: 'rgb(var(--surface) / <alpha-value>)',
        raised: 'rgb(var(--raised) / <alpha-value>)',
        line: 'rgb(var(--line) / <alpha-value>)',
        ink: 'rgb(var(--ink) / <alpha-value>)',
        muted: 'rgb(var(--muted) / <alpha-value>)',
        primary: 'rgb(var(--primary) / <alpha-value>)',
        'on-primary': 'rgb(var(--on-primary) / <alpha-value>)',
        secondary: 'rgb(var(--secondary) / <alpha-value>)',
        accent: 'rgb(var(--accent) / <alpha-value>)',
      },
      /**
       * `ink` is the chat's face: the handwriting font, and the same file the pen
       * draws from. The family name comes from the font bundle at build time (the root
       * layout renders it into `--font-ink`), so it is written down once — in tegaki —
       * and never needs to match by hand.
       */
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
        ink: ['var(--font-ink)'],
      },
      borderRadius: {
        xl2: '1.25rem',
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        breathe: {
          '0%, 100%': { opacity: '0.55' },
          '50%': { opacity: '1' },
        },
        'ink-caret': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.15' },
        },
      },
      animation: {
        'fade-up': 'fade-up 240ms ease-out both',
        breathe: 'breathe 2.6s ease-in-out infinite',
        'ink-caret': 'ink-caret 1s steps(2, end) infinite',
      },
    },
  },
  plugins: [],
};

export default config;
