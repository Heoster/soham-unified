'use client';

/**
 * ChatComposer — the preview's message-entry shell.
 *
 * ── The component being mirrored ─────────────────────────────────────────────
 *
 * This follows the anatomy of Astryx's `ChatComposer`
 * (https://astryx.atmeta.com/components/ChatComposer) slot for slot, so a
 * surface built on it can move to the real package without being rebuilt:
 *
 *   frame        groups the body with an optional status message
 *   body         rounded, elevated surface holding header + input + footer
 *   header       start-aligned actions, end-aligned contextual information
 *   input        the draft (autogrowing, token-capable text)
 *   footer       caller content plus the primary send/stop action
 *   status       one line of error or warning, above or below the body
 *
 * ── Why the package itself is not imported ───────────────────────────────────
 *
 * `@astryxdesign/core@0.7.29` declares `react >=19` and `@stylexjs/stylex` as
 * peers. This app is on React 18.3 / Next 14.2, where StyleX also needs a build
 * plugin. Installing it would either break the production build or force a
 * framework upgrade inside a UI preview — neither is acceptable, so the
 * contract is reproduced here against the existing Tailwind tokens instead.
 * When the app moves to React 19, this file is the only one that changes.
 *
 * ── Behaviour it guarantees ──────────────────────────────────────────────────
 *
 *   • Enter submits, Shift+Enter adds a line break, and an IME composition
 *     session (Japanese, Chinese, Korean input) never submits mid-word;
 *   • the draft grows with the text up to a cap, then scrolls;
 *   • while an answer streams the primary action becomes Stop, so a long
 *     answer can be interrupted without losing the draft;
 *   • an empty or whitespace-only draft cannot be sent.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ArrowUp, Square } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface ChatComposerHandle {
  focus: () => void;
}

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  /** Called on Enter, on the send button, or on ⌘/Ctrl+Enter. */
  onSubmit: () => void;
  /** True while an answer is streaming: the send action becomes Stop. */
  isStreaming?: boolean;
  onStop?: () => void;
  placeholder?: string;
  disabled?: boolean;
  /** One line of error or warning, rendered under the body. */
  status?: string;
  /** End-aligned contextual information in the header (model, context use). */
  headerEnd?: ReactNode;
  /** Start-aligned actions in the header. */
  headerStart?: ReactNode;
  /** Caller content in the footer, left of the send action (e.g. a hint). */
  footerStart?: ReactNode;
  /** Hard cap on the draft, mirrored as a counter in the footer. */
  maxLength?: number;
  className?: string;
}

/** Input grows until this height, then scrolls. Roughly eight lines. */
const MAX_INPUT_HEIGHT = 168;

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  {
    value,
    onChange,
    onSubmit,
    isStreaming = false,
    onStop,
    placeholder = 'Ask SOHAM anything…',
    disabled = false,
    status,
    headerEnd,
    headerStart,
    footerStart,
    maxLength = 8_000,
    className,
  },
  ref,
) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Set during an IME composition so Enter commits the word instead of sending.
  const composingRef = useRef(false);

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
  }));

  // Grow with the content, then scroll. Reset scroll so a shrunken draft does
  // not keep a stale offset.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, MAX_INPUT_HEIGHT)}px`;
    input.style.overflowY = input.scrollHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
  }, [value]);

  const send = useCallback(() => {
    if (disabled || isStreaming) return;
    if (!value.trim()) return;
    onSubmit();
  }, [disabled, isStreaming, onSubmit, value]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== 'Enter') return;
      if (composingRef.current || event.nativeEvent.isComposing) return;

      // Shift+Enter is a newline; ⌘/Ctrl+Enter sends from anywhere in the draft.
      if (event.shiftKey) return;
      event.preventDefault();
      send();
    },
    [send],
  );

  const canSend = !disabled && !isStreaming && value.trim().length > 0;
  const remaining = maxLength - value.length;

  return (
    <div data-slot="frame" className={cn('flex w-full flex-col gap-1.5', className)}>
      {/* body — the elevated surface */}
      <div
        data-slot="body"
        className={cn(
          'rounded-2xl border border-border/80 bg-card/85 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_32px_-18px_rgba(15,23,42,0.35)] backdrop-blur-sm transition',
          'focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/15',
          disabled && 'opacity-60',
        )}
      >
        {(headerStart || headerEnd) && (
          <div
            data-slot="header"
            className="flex min-h-9 items-center justify-between gap-2 px-3 pt-2 text-xs text-muted-foreground"
          >
            <div className="flex items-center gap-1.5">{headerStart}</div>
            <div className="flex items-center gap-1.5">{headerEnd}</div>
          </div>
        )}

        {/* input */}
        <label className="sr-only" htmlFor="preview-composer-input">
          Message
        </label>
        <textarea
          ref={inputRef}
          id="preview-composer-input"
          data-slot="input"
          rows={1}
          value={value}
          disabled={disabled}
          maxLength={maxLength}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          className={cn(
            'block w-full resize-none bg-transparent px-3.5 py-2.5 text-[15px] leading-6 text-foreground outline-none',
            'placeholder:text-muted-foreground/70',
          )}
        />

        {/* footer */}
        <div
          data-slot="footer"
          className="flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-1"
        >
          <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
            {footerStart}
          </div>

          <div className="flex items-center gap-2">
            {remaining < 400 && (
              <span className={cn('text-[11px]', remaining < 0 ? 'text-destructive' : 'text-muted-foreground')}>
                {remaining}
              </span>
            )}

            {isStreaming && onStop ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generating"
                className="grid h-8 w-8 place-items-center rounded-full border border-border bg-background text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={send}
                disabled={!canSend}
                aria-label="Send message"
                className={cn(
                  'grid h-8 w-8 place-items-center rounded-full transition',
                  'bg-primary text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                  canSend ? 'hover:opacity-90' : 'cursor-not-allowed opacity-40',
                )}
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2.5} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* status — one line, under the body, only when there is one */}
      {status && (
        <p data-slot="status" role="status" className="px-1 text-xs text-destructive">
          {status}
        </p>
      )}
    </div>
  );
});
