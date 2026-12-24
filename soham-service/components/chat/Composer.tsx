'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * The input. Astryx calls this a Chat Composer, and the shape is the familiar one:
 * a bordered well, a growing textarea, and the controls that belong to the message
 * rather than to the app.
 *
 * The textarea is set in the handwriting face too, at a slightly smaller size than a
 * message: you are writing the thing, so it should look written — but long prompts
 * still need to be readable while you edit them.
 *
 * Enter sends, Shift+Enter breaks the line, and while a reply is streaming the send
 * button becomes Stop — a stream you cannot stop is a spinner with better manners.
 */
export function Composer({
  onSend,
  onStop,
  streaming,
  disabled,
}: {
  onSend: (text: string) => void;
  onStop: () => void;
  streaming: boolean;
  disabled?: boolean;
}) {
  const [value, setValue] = useState('');
  const textarea = useRef<HTMLTextAreaElement>(null);

  // Grow with the content, up to a point, then scroll.
  useEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 220)}px`;
  }, [value]);

  function submit() {
    const text = value.trim();
    if (!text || streaming || disabled) return;
    onSend(text);
    setValue('');
  }

  return (
    <div className="border-t border-line bg-bg/80 px-4 pb-4 pt-3 backdrop-blur sm:px-6">
      <div className="mx-auto w-full max-w-3xl">
        <div className="rounded-2xl border border-line bg-surface/90 shadow-[0_1px_0_rgb(var(--line))] focus-within:border-muted/50">
          <textarea
            ref={textarea}
            value={value}
            onChange={event => setValue(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder="Ask anything — the answer streams in, and the ink follows it."
            aria-label="Message"
            className="max-h-[220px] w-full resize-none bg-transparent px-4 pt-3.5 font-ink text-[1.2rem] leading-[1.55] outline-none placeholder:text-muted/70"
          />

          <div className="flex items-center gap-2 px-3 pb-2.5 pt-1">
            <span className="ml-auto text-[11px] tabular-nums text-muted/70">
              {value.length > 0 ? `${value.length}` : 'Enter to send · Shift+Enter for a line'}
            </span>

            {streaming ? (
              <button
                type="button"
                onClick={onStop}
                className="flex items-center gap-1.5 rounded-full border border-line bg-raised px-3 py-1.5 text-xs font-medium transition hover:border-accent/60"
              >
                <span className="h-2 w-2 rounded-[2px] bg-accent" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!value.trim() || Boolean(disabled)}
                className="flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary transition enabled:hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Send
                <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2 6h7M6 3l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
