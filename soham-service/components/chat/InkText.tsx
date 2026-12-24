'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode } from 'react';

const Handwritten = dynamic(() => import('./Handwritten'), {
  ssr: false,
  loading: () => null,
});

/**
 * Assistant text: always set in the handwriting face, and drawn stroke by stroke
 * while it streams.
 *
 * The important change from the first cut is that the pen is no longer a special
 * effect applied to ordinary text — the handwriting *is* the chat's typeface. That
 * is why the finished message is plain DOM text rather than a kept canvas: the words
 * look identical either way, and a thread of twenty messages should not leave twenty
 * engines running to reproduce a look the font already gives for free.
 *
 * If the engine fails to load — an old browser without wasm, a blocked asset — the
 * boundary below renders the same text in the same font, unanimated. Losing the
 * animation is cosmetic; losing the answer is not.
 */

class InkBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * The shared text style: one place, so the canvas and the DOM cannot drift apart —
 * the renderer is given the same size and line height in Handwritten.tsx.
 */
export const INK_TEXT_CLASS = 'font-ink text-[1.35rem] leading-[1.55]';

export function InkText({ text, streaming }: { text: string; streaming: boolean }) {
  const plain = <div className={`whitespace-pre-wrap ${INK_TEXT_CLASS}`}>{text}</div>;

  if (!streaming || !text.trim()) return plain;

  return (
    <InkBoundary fallback={plain}>
      {/* The underlying words stay in the layout — they are what you select and what
          a screen reader reads — but are hidden by `.ink-live` while the pen moves. */}
      <div className={`ink-live min-h-[1.55em] select-text ${INK_TEXT_CLASS}`}>
        <Handwritten text={text} />
      </div>
    </InkBoundary>
  );
}
