'use client';

/**
 * ThinkingIndicator — what SOHAM shows between "sent" and the first token.
 *
 * This is a PLACEHOLDER, not a report of what the server is doing. The old
 * version echoed the stream's pipeline stage ("Searching the web",
 * "Generating image", …), which promised work that may not be happening and
 * named tools the user never asked about. Now the waiting text is a rotating
 * list of short, non-committal phrases — it reads as "working on it" without
 * claiming a specific action.
 *
 * What it does NOT do:
 *   • it never shows the server's status string
 *   • it never mentions web search, or any tool by name
 *
 * Once tokens arrive, three bouncing dots ride at the end of the reply
 * (TypingDots) until it is finished.
 */

import {useEffect, useState} from 'react';
import {cn} from '@/lib/utils';
import {Loader2, Sparkles} from 'lucide-react';
import {SohamLogo} from '@/components/soham-logo';

/**
 * The placeholder lines, in order. Deliberately vague: they describe the
 * experience of waiting, not a specific tool the backend may or may not use.
 */
const PLACEHOLDER_LINES = [
  'Thinking it through',
  'Putting that together',
  'Working on your answer',
  'Checking the details',
  'Getting that ready',
] as const;

/** How long each placeholder line stays on screen before the next one. */
const PLACEHOLDER_INTERVAL_MS = 2600;

interface ThinkingIndicatorProps {
  /**
   * @deprecated No longer displayed. The indicator shows its own placeholder
   * text and never repeats the stream's pipeline status, so passing a value
   * has no visible effect. Kept so existing callers keep type-checking.
   */
  status?: string;
  className?: string;
}

/** A three-dot "is typing" animation, used at the end of a streaming reply. */
export function TypingDots({className, label = 'SOHAM is typing'}: {className?: string; label?: string}) {
  return (
    <span className={cn('typing-dots inline-flex items-end gap-1', className)} role="status" aria-label={label}>
      <span className="typing-dot" />
      <span className="typing-dot" />
      <span className="typing-dot" />
    </span>
  );
}

export function ThinkingIndicator({className}: ThinkingIndicatorProps) {
  const [lineIndex, setLineIndex] = useState(0);

  // Advance the placeholder on a timer, and wrap around so a slow reply keeps
  // showing motion instead of freezing on one phrase.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setLineIndex(current => (current + 1) % PLACEHOLDER_LINES.length);
    }, PLACEHOLDER_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const line = PLACEHOLDER_LINES[lineIndex];

  return (
    <div
      className={cn('thinking-indicator flex items-start gap-3', className)}
      // The visible line changes every couple of seconds; announcing each
      // change would make a screen reader chatter. Announce only that SOHAM is
      // working, and hide the rotating text from assistive tech.
      role="status"
      aria-live="polite"
      aria-label="SOHAM is thinking"
    >
      <div className="thinking-indicator-orb relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 md:h-10 md:w-10">
        <span className="absolute inset-0 animate-ping rounded-full bg-primary/20 [animation-duration:2.4s]" aria-hidden="true" />
        <SohamLogo size={18} className="relative" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="inline-flex max-w-full items-center gap-2 rounded-2xl rounded-tl-sm border border-border/60 bg-muted/60 px-3 py-2.5 shadow-sm">
          <Sparkles className="h-3.5 w-3.5 shrink-0 animate-pulse text-primary" aria-hidden="true" />
          {/* key on the index so each new line fades in as its own element */}
          <span
            key={line}
            // `thinking-shimmer` is the width-animated sweep B.5 asks for; it
            // runs over NEUTRAL text, not the server's stage label.
            className="thinking-placeholder-text thinking-shimmer truncate text-sm font-medium"
            aria-hidden="true"
          >
            {line}
          </span>
          <TypingDots className="ml-0.5 shrink-0" label="Thinking" />
        </div>

        <p className="thinking-indicator-sub mt-1.5 pl-1 text-[11px] text-muted-foreground" aria-hidden="true">
          This usually takes a few seconds
        </p>
      </div>
    </div>
  );
}

interface StreamStatusProps {
  /**
   * @deprecated No longer displayed — the ribbon shows neutral text. Pass
   * nothing at all; `visibility` is what turns the ribbon on now.
   */
  status?: string;
  /** @deprecated Ignored. Finished stages are no longer listed. */
  completed?: string[];
  /**
   * Whether the ribbon should be in the layout at all. Previously inferred
   * from `status`/`completed`; now explicit so the caller can say "work is
   * happening" without naming a stage.
   */
  visible?: boolean;
  className?: string;
}

/**
 * StreamStatus — the ribbon above the message box while SOHAM works.
 *
 * Like ThinkingIndicator, this is a placeholder. It used to print the server's
 * stage names — including "Searching the web…" — and tick off each one as it
 * finished. That narrated tool use the user did not ask about and, when the
 * backend skipped a tool, showed a stage that never happened. It now shows a
 * single neutral line, and its `status`/`completed` props are accepted for
 * compatibility but ignored.
 */
export function StreamStatus({status, completed = [], visible, className}: StreamStatusProps) {
  // `visible` is authoritative when given. Falling back to the legacy props
  // keeps any older caller working.
  const isVisible = visible ?? (Boolean(status) || completed.length > 0);
  if (!isVisible) return null;

  return (
    <div className={cn('stream-status flex items-center justify-center', className)}>
      <span className="stream-status-current flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-[11px] font-medium text-primary">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        <span className="stream-status-text" aria-hidden="true">Working on it…</span>
        <span className="sr-only" role="status" aria-live="polite">SOHAM is working on your answer</span>
      </span>
    </div>
  );
}
