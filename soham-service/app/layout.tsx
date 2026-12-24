import type { Metadata, Viewport } from 'next';
import type { CSSProperties } from 'react';

// The same bundle the handwriting engine draws from. Imported here, in a server
// component, only so its `fontFaceCSS` can be rendered into <head>: the browser gets
// the face at parse time, before any JavaScript runs, and the DOM text and the pen
// strokes are guaranteed to be the same file with the same metrics.
import caveat from 'tegaki/fonts/caveat';

import { DEFAULT_THEME, THEME_STORAGE_KEY } from '@/lib/palettes';
import './globals.css';

export const metadata: Metadata = {
  title: 'SOHAM',
  description:
    'One deployable: chat, search and tools in a Next.js app that runs entirely on Vercel — no separate backend to host.',
  applicationName: 'SOHAM',
  openGraph: {
    title: 'SOHAM',
    description: 'Chat, search and tools in one Vercel-deployable app.',
    type: 'website',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0c1819' },
    { media: '(prefers-color-scheme: light)', color: '#f2ede6' },
  ],
};

/**
 * The theme attribute is set before first paint, from a tiny inline script.
 *
 * Doing it in React would mean the page renders in the default palette and then
 * flashes to the chosen one — a visible blink on every navigation, because the
 * layout renders on the server where `localStorage` does not exist. Three lines of
 * inline script is the honest fix, and it is why there is a `suppressHydrationWarning`
 * on <html>: the server cannot know what this script will decide.
 */
const themeBootScript = `
try {
  var stored = localStorage.getItem('${THEME_STORAGE_KEY}');
  var allowed = ['ember', 'nocturne', 'aurora', 'paper'];
  document.documentElement.dataset.theme = allowed.indexOf(stored) >= 0 ? stored : '${DEFAULT_THEME}';
} catch (error) {
  document.documentElement.dataset.theme = '${DEFAULT_THEME}';
}
`;

/**
 * Chat is written by hand, permanently: every message body, the composer and the
 * palette previews are set in Caveat, and the streaming animation draws over the
 * same face rather than swapping into it. `family` comes from the bundle, so a
 * changed font in the dependency is picked up here without a second copy of its name.
 */
const INK_FAMILY = `'${caveat.family}', '${caveat.fullFamily ?? 'Caveat'}', ui-rounded, cursive`;

/**
 * The bundle ships its own `fontFaceCSS`, which is exactly right except that it has no
 * `font-display`. Without one, the browser hides handwritten text for up to three
 * seconds on a slow connection; with `swap`, it shows the fallback and swaps. Written
 * from the bundle's own fields rather than by patching its string, so a rebranded
 * bundle still works.
 */
const INK_FACE_CSS = [
  `@font-face { font-family: '${caveat.family}'; src: url(${caveat.fontUrl}) format('truetype'); font-display: swap; }`,
  caveat.fullFontUrl && caveat.fullFamily
    ? `@font-face { font-family: '${caveat.fullFamily}'; src: url(${caveat.fullFontUrl}) format('truetype'); font-display: swap; }`
    : '',
]
  .filter(Boolean)
  .join('\n');

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme={DEFAULT_THEME}
      style={{ '--font-ink': INK_FAMILY } as CSSProperties}
      suppressHydrationWarning
    >
      <head>
        {/* The face every chat message is set in; fetched before hydration, so the
            first paragraph does not flash in a sans-serif and swap. */}
        <link rel="preload" as="font" type="font/ttf" href={caveat.fontUrl} crossOrigin="anonymous" />
        <style dangerouslySetInnerHTML={{ __html: INK_FACE_CSS }} />
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
