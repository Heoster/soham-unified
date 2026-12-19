'use client';

/**
 * The composer embedded in the preview landing page.
 *
 * It is the same component the chat uses, which is the point: a visitor can feel
 * the keyboard contract (Enter sends, Shift+Enter breaks, Stop while streaming)
 * before committing to a conversation. Sending here carries the draft to
 * `/preview/chat` rather than answering in place, so there is exactly one place
 * where messages are exchanged.
 */

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import { ChatComposer, type ChatComposerHandle } from './chat-composer';

export function LandingComposer() {
  const [draft, setDraft] = useState('');
  const composerRef = useRef<ChatComposerHandle>(null);
  const router = useRouter();

  const go = () => {
    const text = draft.trim();
    router.push(text ? `/preview/chat?draft=${encodeURIComponent(text)}` : '/preview/chat');
  };

  return (
    <ChatComposer
      ref={composerRef}
      value={draft}
      onChange={setDraft}
      onSubmit={go}
      placeholder="Ask SOHAM anything — this opens the preview chat…"
      headerEnd={<span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">preview</span>}
      footerStart={
        <>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            backend connected
          </span>
          <span className="hidden sm:inline">Enter to send</span>
        </>
      }
    />
  );
}
