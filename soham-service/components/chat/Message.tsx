'use client';

import { InkText } from './InkText';
import { ToolCard } from './ToolCard';
import type { ChatMessage } from '@/lib/chat/types';

/**
 * One message, in Astryx's chat vocabulary: an author line with metadata, the body,
 * the tool calls that produced it, and a footer that says who answered.
 *
 * The metadata line is not decoration. A chat that will not tell you whether a model
 * or a script replied — and how long it took — is asking to be trusted rather than
 * read, and this one can afford to say.
 */
export function Message({
  message,
  streaming,
  ink,
}: {
  message: ChatMessage;
  streaming: boolean;
  ink: boolean;
}) {
  if (message.role === 'system') {
    return (
      <div className="my-3 flex justify-center">
        <p className="rounded-full border border-line bg-surface/70 px-3 py-1 text-[11px] text-muted">
          {message.content}
        </p>
      </div>
    );
  }

  const isUser = message.role === 'user';

  return (
    <article className={`group animate-fade-up py-4 ${isUser ? 'flex justify-end' : ''}`}>
      <div className={isUser ? 'max-w-[85%]' : 'w-full'}>
        {!isUser && (
          <header className="mb-1.5 flex items-center gap-2 text-[11px] text-muted">
            <span className="grid h-5 w-5 place-items-center rounded-full border border-line bg-raised text-[9px] font-semibold tracking-tight">
              S
            </span>
            <span className="font-medium text-ink">SOHAM</span>
            {message.meta && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{message.meta.model}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{message.meta.ms} ms</span>
                {message.meta.mode === 'demo' && (
                  <span className="rounded-full border border-accent/40 bg-accent/10 px-1.5 py-px text-[10px] text-accent">
                    demo
                  </span>
                )}
              </>
            )}
            {streaming && (
              <>
                <span aria-hidden="true">·</span>
                <span className="animate-breathe">writing</span>
              </>
            )}
          </header>
        )}

        {isUser ? (
          <div className="rounded-2xl rounded-br-md border border-line bg-surface/80 px-4 py-2.5 text-[15px] leading-relaxed">
            <p className="whitespace-pre-wrap">{message.content}</p>
          </div>
        ) : (
          <>
            {message.toolCalls?.map(call => <ToolCard key={call.id} call={call} />)}
            <InkText text={message.content} streaming={streaming} enabled={ink} />
            {streaming && !ink && (
              <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 bg-primary animate-ink-caret" />
            )}
            {message.error && (
              <p className="mt-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-xs text-accent">
                {message.error}
              </p>
            )}
          </>
        )}
      </div>
    </article>
  );
}
