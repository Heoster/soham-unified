'use client';

/**
 * The ink itself: tegaki, drawing the text stroke by stroke.
 *
 * Loaded only in the browser (see InkText), because the engine carries a wasm
 * shaper and extracts glyph strokes — none of which means anything on the server,
 * and all of which would bloat the server bundle.
 *
 * `catchUp` is the setting that matters for SSE: the pen speeds up while it is
 * behind the stream instead of falling further behind as each token arrives, so a
 * fast model does not leave the reader waiting for handwriting to finish a
 * paragraph that arrived ten seconds ago.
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
        fontSize: '1.25rem',
        lineHeight: 1.7,
        // The engine paints over the text it is animating; the ink colour is the
        // palette's, so the handwriting is part of the theme rather than a
        // decoration pasted on top of it.
        color: 'rgb(var(--ink))',
      }}
    >
      {text}
    </TegakiRenderer>
  );
}
