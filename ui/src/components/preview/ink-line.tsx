'use client';

/**
 * InkLine — text that is written by hand, stroke by stroke.
 *
 * Uses Tegaki (https://tegaki.ink), which reads a font's real stroke data and
 * draws the glyphs on a canvas over the same text in the DOM. The text stays
 * selectable, copyable and readable by a screen reader, which is why this is a
 * renderer over real text rather than an SVG squiggle.
 *
 * ── Three deliberate decisions ───────────────────────────────────────────────
 *
 * 1. **Client-only, dynamically imported.** Tegaki ships stroke data and a
 *    canvas engine; none of it can run on the server, and none of it should be
 *    in the first-load bundle for a page the visitor may never scroll. It is
 *    fetched after mount.
 * 2. **The plain text renders first.** Server HTML, no-JavaScript visitors and
 *    a failed font fetch all get the sentence in the display face. The drawing
 *    replaces it only once it is genuinely ready, so nothing is ever blank.
 * 3. **Failure is silent and harmless.** If the import throws, the words are
 *    still there — which is the entire message. A decorative effect must never
 *    be able to break the page under it.
 */

import { useEffect, useState, type ComponentType, type CSSProperties } from 'react';

/** The slice of Tegaki's renderer this file uses. */
interface InkRendererProps {
  font: unknown;
  children?: string;
  style?: CSSProperties;
  className?: string;
}

type InkRenderer = ComponentType<InkRendererProps>;

interface LoadedInk {
  Renderer: InkRenderer;
  font: unknown;
}

export interface InkLineProps {
  text: string;
  className?: string;
  style?: CSSProperties;
  /** Accessible label for the animation, when it differs from the text. */
  label?: string;
}

export function InkLine({ text, className, style, label }: InkLineProps) {
  const [ink, setInk] = useState<LoadedInk | null>(null);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const [reactModule, fontModule] = await Promise.all([
          import('tegaki/react'),
          import('tegaki/fonts/caveat'),
        ]);

        const Renderer = (reactModule as unknown as { TegakiRenderer?: InkRenderer }).TegakiRenderer;
        const font = (fontModule as unknown as { default?: unknown }).default;

        if (!cancelled && Renderer && font) setInk({ Renderer, font });
      } catch {
        // Keep the plain text. Nothing to report: the fallback is the message.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <span className={className} style={style} role="img" aria-label={label ?? text}>
      {ink ? (
        <ink.Renderer font={ink.font} aria-hidden="true">
          {text}
        </ink.Renderer>
      ) : (
        <span aria-hidden="true">{text}</span>
      )}
    </span>
  );
}
