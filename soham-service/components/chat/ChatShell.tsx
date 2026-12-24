'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { streamChat } from '@/lib/chat/stream';
import type { ChatMessage, ToolCall } from '@/lib/chat/types';

import { Composer } from './Composer';
import { Message } from './Message';

/**
 * The chat surface: thread, messages, composer.
 *
 * State is one array of messages plus one streaming id. Everything the UI does in
 * between — the writing indicator, the growing text, the tool card that finishes —
 * is derived from those two, so there is no second source of truth to fall out of
 * step with the stream.
 */

const OPENING: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Ask me anything. Replies stream in over SSE and the ink follows the text as it arrives — turn the pen off with the Ink switch if you would rather read at speed.',
  meta: { mode: 'demo', model: 'built-in demo', ms: 0 },
};

const SUGGESTIONS = [
  'How does the streaming work?',
  'Tell me about the handwriting animation.',
  'Which palettes are there?',
];

let counter = 0;
const nextId = () => `m${Date.now().toString(36)}-${(counter += 1)}`;

export function ChatShell() {
  const [messages, setMessages] = useState<ChatMessage[]>([OPENING]);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [ink, setInk] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const scrollArea = useRef<HTMLDivElement>(null);

  const streaming = streamingId !== null;

  // Keep the newest text in view, but do not yank the page if the reader has
  // scrolled up to re-read something while a reply is being written.
  useEffect(() => {
    const area = scrollArea.current;
    if (!area) return;
    const distanceFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    if (distanceFromBottom < 160) area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  useEffect(() => () => abort.current?.abort(), []);

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setStreamingId(null);
  }, []);

  const send = useCallback(
    async (text: string) => {
      const userMessage: ChatMessage = { id: nextId(), role: 'user', content: text };
      const replyId = nextId();
      const reply: ChatMessage = { id: replyId, role: 'assistant', content: '', toolCalls: [] };

      const history = [...messages, userMessage].filter(message => message.id !== 'welcome');

      setMessages(current => [...current, userMessage, reply]);
      setStreamingId(replyId);

      const controller = new AbortController();
      abort.current = controller;

      const patch = (change: (message: ChatMessage) => ChatMessage) =>
        setMessages(current => current.map(message => (message.id === replyId ? change(message) : message)));

      try {
        for await (const event of streamChat(
          {
            messages: history.map(({ role, content }) => ({ role, content })),
            ink,
          },
          controller.signal,
        )) {
          if (event.event === 'meta') {
            patch(message => ({ ...message, meta: { ...event.data, ms: 0 } }));
          } else if (event.event === 'tool') {
            patch(message => {
              const call = event.data as ToolCall;
              const others = (message.toolCalls ?? []).filter(existing => existing.id !== call.id);
              return { ...message, toolCalls: [...others, call] };
            });
          } else if (event.event === 'token') {
            patch(message => ({ ...message, content: message.content + event.data.text }));
          } else if (event.event === 'done') {
            patch(message => ({
              ...message,
              meta: message.meta
                ? { ...message.meta, ms: event.data.ms, tokens: event.data.tokens }
                : { mode: 'demo', model: 'built-in demo', ms: event.data.ms, tokens: event.data.tokens },
            }));
          } else if (event.event === 'error') {
            patch(message => ({ ...message, error: event.data.message }));
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          const detail = error instanceof Error ? error.message : String(error);
          patch(message => ({ ...message, error: detail || 'The stream ended unexpectedly.' }));
        }
      } finally {
        abort.current = null;
        setStreamingId(current => (current === replyId ? null : current));
      }
    },
    [ink, messages],
  );

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between border-b border-line bg-bg/80 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex items-center gap-3">
          <Link href="/" className="flex items-center gap-2 text-sm font-semibold tracking-[0.2em]">
            <span className="inline-block h-2 w-2 rounded-full bg-primary shadow-[0_0_14px_rgb(var(--glow)/0.9)]" />
            SOHAM
          </Link>
          <span className="hidden rounded-full border border-line px-2 py-0.5 text-[10px] text-muted sm:inline">
            one deployment
          </span>
        </div>
        <nav className="flex items-center gap-1 text-xs">
          <Link href="/themes" className="rounded-full px-3 py-1.5 text-muted transition hover:text-ink">
            Themes
          </Link>
          <button
            type="button"
            onClick={() => {
              stop();
              setMessages([OPENING]);
            }}
            className="rounded-full border border-line px-3 py-1.5 transition hover:border-muted/50"
          >
            New chat
          </button>
        </nav>
      </header>

      <div ref={scrollArea} className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
          {messages.map(message => (
            <Message
              key={message.id}
              message={message}
              streaming={message.id === streamingId}
              ink={ink}
            />
          ))}

          {messages.length === 1 && (
            <div className="mt-2 flex flex-wrap gap-2 pb-6">
              {SUGGESTIONS.map(suggestion => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void send(suggestion)}
                  className="rounded-full border border-line bg-surface/70 px-3.5 py-1.5 text-xs text-muted transition hover:border-primary/50 hover:text-ink"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}

          <div className="h-6" />

          <p className="pb-8 text-center text-[10px] text-muted/60">
            {ink ? 'Handwriting on' : 'Handwriting off'} · replies stream over SSE ·
            messages are not stored
          </p>
        </div>
      </div>

      <Composer
        onSend={text => void send(text)}
        onStop={stop}
        streaming={streaming}
        ink={ink}
        onToggleInk={setInk}
      />
    </div>
  );
}
