'use client';

/**
 * The pen.
 *
 * Loaded only in the browser (see InkText): the engine carries the bundle's stroke
 * data and does its shaping in a canvas, none of which means anything on the server.
 *
 * `catchUp` is the setting that matters for SSE: while tokens are still arriving the
 * pen speeds up instead of falling further behind, so a fast model does not leave the
 * reader waiting for handwriting to finish a paragraph that arrived seconds ago.
 *
 * The size and line height here are deliberately the same numbers as INK_TEXT_CLASS
 * in InkText.tsx: the canvas sits exactly over the text it replaces, and a drift of a
 * pixel shows up as a wobble on every line.
 */

import { TegakiRenderer } from 'tegaki/react';
import caveat from 'tegaki/fonts/caveat';

export default function Handwritten({ text }: { text: string }) {
  return (
    <TegakiRenderer
      font={caveat}
      time={{ mode: 'uncontrolled', speed: 2.8, catchUp: 0.9 }}
      reducedMotion="user"
      style={{
        fontSize: '1.35rem',
        lineHeight: 1.55,
        color: 'rgb(var(--ink))',
      }}
    >
      {text}
    </TegakiRenderer>
  );
}
