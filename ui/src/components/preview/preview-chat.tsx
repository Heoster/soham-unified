'use client';

/**
 * PreviewChat — the conversation surface for `/preview/chat`.
 *
 * This is a *preview* by construction: it talks to the same `/chat/stream`
 * endpoint through the same authenticated proxy as production, but it renders
 * only words and models no widgets, attachments, memory or history storage.
 * The point is to show the surface, not to become a second chat client.
 *
 * Signed out it still works: the request goes out anonymous, the backend
 * degrades that turn (no profile, no server-side history) and answers anyway.
 * That is a real product behaviour, so the header says "anonymous" plainly
 * rather than hiding it behind a sign-in wall.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Sparkles } from 'lucide-react';

import { MathMarkdown } from '@/components/math-markdown';
import { cn } from '@/lib/utils';
import { streamPreview, type PreviewTurn } from '@/lib/preview-chat';

import { ChatComposer, type ChatComposerHandle } from './chat-composer';

interface Turn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  state: 'streaming' | 'done' | 'error';
  model?: string;
}

const SUGGESTIONS = [
  'Explain what this preview proves about SOHAM',
  'Write a haiku about ink',
  'What can the backend actually do?',
];

/** Turns sent as context. Matches what the production screen sends. */
const HISTORY_LIMIT = 12;

export function PreviewChat({ initialDraft = '' }: { initialDraft?: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState(initialDraft);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const composerRef = useRef<ChatComposerHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const counterRef = useRef(0);
  // Whether the view should follow the answer. Cleared when the reader scrolls
  // up to look at something, so a streaming answer never yanks the page.
  const stickRef = useRef(true);

  const isStreaming = turns.some((turn) => turn.state === 'streaming');

  const nextId = () => {
    counterRef.current += 1;
    return `t${counterRef.current}`;
  };

  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !stickRef.current) return;
    node.scrollTop = node.scrollHeight;
  }, [turns]);

  const handleScroll = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    stickRef.current = distance < 80;
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setTurns((prev) => prev.map((turn) => (turn.state === 'streaming' ? { ...turn, state: 'done' } : turn)));
    setStatus(null);
  }, []);

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      if (!message) return;

      const history: PreviewTurn[] = turns
        .filter((turn) => turn.state === 'done' && turn.content.trim())
        .map(({ role, content }) => ({ role, content }))
        .slice(-HISTORY_LIMIT);

      const assistantId = nextId();
      setError(null);
      setStatus('Thinking…');
      setDraft('');
      stickRef.current = true;
      setTurns((prev) => [
        ...prev,
        { id: nextId(), role: 'user', content: message, state: 'done' },
        { id: assistantId, role: 'assistant', content: '', state: 'streaming' },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      const result = await streamPreview({
        message,
        history,
        signal: controller.signal,
        onStatus: (text) => setStatus(text),
        onToken: (token) => {
          setStatus(null);
          setTurns((prev) =>
            prev.map((turn) => (turn.id === assistantId ? { ...turn, content: turn.content + token } : turn)),
          );
        },
      });

      abortRef.current = null;
      setStatus(null);

      if (result.aborted) {
        setTurns((prev) => prev.map((turn) => (turn.id === assistantId ? { ...turn, state: 'done' } : turn)));
        return;
      }

      if (!result.ok) {
        const failure = result.error ?? 'The backend could not answer that.';
        setError(failure);
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === assistantId
              ? { ...turn, state: turn.content.trim() ? 'done' : 'error', content: turn.content }
              : turn,
          ),
        );
        return;
      }

      setTurns((prev) =>
        prev.map((turn) => (turn.id === assistantId ? { ...turn, state: 'done', model: result.modelUsed } : turn)),
      );
      composerRef.current?.focus();
    },
    [turns],
  );

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setTurns([]);
    setError(null);
    setStatus(null);
    setDraft('');
    setStatus(null);
    composerRef.current?.focus();
  }, []);

  const lastModel = [...turns].reverse().find((turn) => turn.model)?.model;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6"
        aria-live="polite"
        aria-busy={isStreaming}
      >
        <div className="mx-auto w-full max-w-2xl space-y-6">
          {turns.length === 0 && (
            <div className="pt-8">
              <div className="mb-6 flex items-center gap-2 text-sm text-muted-foreground">
                <Sparkles className="h-4 w-4" />
                <span className="font-medium text-foreground">A preview of the SOHAM surface</span>
              </div>
              <p className="max-w-lg text-[15px] leading-7 text-muted-foreground">
                Every answer below comes from the live backend through the same proxy the production chat uses. No
                widgets, no memory writes, no history stored — just the words, on a composer built to Astryx&apos;s
                anatomy.
              </p>
              <div className="mt-6 flex flex-wrap gap-2">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => {
                      setDraft(suggestion);
                      composerRef.current?.focus();
                    }}
                    className="rounded-full border border-border/80 bg-card/60 px-3 py-1.5 text-xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          )}

          {turns.map((turn) =>
            turn.role === 'user' ? (
              <div key={turn.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-[15px] leading-6 text-primary-foreground shadow-sm">
                  <p className="whitespace-pre-wrap break-words">{turn.content}</p>
                </div>
              </div>
            ) : (
              <div key={turn.id} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-muted-foreground">
                  <span className="grid h-5 w-5 place-items-center rounded-full border border-border/80 bg-card text-[9px] font-semibold text-foreground">
                    S
                  </span>
                  SOHAM
                  {turn.model && <span className="normal-case tracking-normal text-muted-foreground/70">· {turn.model}</span>}
                </div>
                <div className="text-[15px] leading-7 text-foreground [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:bg-muted [&_pre]:p-3 [&_table]:w-full [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1">
                  {turn.content ? (
                    <MathMarkdown breaks>{turn.content}</MathMarkdown>
                  ) : (
                    <span className="text-muted-foreground">{status ?? 'Thinking…'}</span>
                  )}
                  {turn.state === 'streaming' && turn.content && (
                    <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 animate-pulse bg-foreground/70 align-middle" />
                  )}
                  {turn.state === 'error' && (
                    <span className="mt-2 block text-sm text-destructive">
                      {error ?? 'That answer did not arrive.'}
                    </span>
                  )}
                </div>
              </div>
            ),
          )}
        </div>
      </div>

      <div className="border-t border-border/60 bg-background/80 px-4 py-3 backdrop-blur sm:px-6">
        <div className="mx-auto w-full max-w-2xl">
          <ChatComposer
            ref={composerRef}
            value={draft}
            onChange={setDraft}
            onSubmit={() => void send(draft)}
            isStreaming={isStreaming}
            onStop={stop}
            status={error ?? undefined}
            headerEnd={
              <>
                {lastModel && (
                  <span className="rounded-full border border-border/70 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {lastModel}
                  </span>
                )}
                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">anonymous</span>
              </>
            }
            footerStart={
              <>
                <button
                  type="button"
                  onClick={reset}
                  disabled={turns.length === 0}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 transition hover:text-foreground disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  New chat
                </button>
                <span className="hidden sm:inline">Enter to send · Shift+Enter for a new line</span>
              </>
            }
            className={cn(isStreaming && 'cursor-progress')}
          />
        </div>
      </div>
    </div>
  );
}
