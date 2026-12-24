'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode } from 'react';

const Handwritten = dynamic(() => import('./Handwritten'), {
  ssr: false,
  loading: () => null,
});

/**
 * Assistant text, written by hand while it streams and plain once it has landed.
 *
 * Two reasons for the switch rather than keeping the canvas forever:
 *
 *   · the handwriting is a way of showing *arrival*; once the message has arrived it
 *     is just harder to read than text;
 *   · the canvas is per-message work, and a thread of twenty of them should not
 *     leave twenty engines running.
 *
 * If the engine fails to load — an old browser without wasm, a blocked asset — the
 * boundary below renders the finished text instead. Losing the animation is a
 * cosmetic failure; losing the answer is not.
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

export function InkText({ text, streaming, enabled }: { text: string; streaming: boolean; enabled: boolean }) {
  const plain = (
    <div className="whitespace-pre-wrap text-[15px] leading-relaxed">{text}</div>
  );

  if (!enabled || !streaming || !text.trim()) return plain;

  return (
    <InkBoundary fallback={plain}>
      {/* The underlying words stay selectable and readable to a screen reader; the
          class hides them only while the pen is still moving. */}
      <div className="ink-live min-h-[1.7em] select-text animate-fade-up">
        <Handwritten text={text} />
      </div>
    </InkBoundary>
  );
}
