'use client';

/**
 * ChatMessages — the scrolling message list.
 *
 * Three things happen here that make the chat feel alive:
 *   • a new message scrolls into view, and while a reply streams the view
 *     follows it only when the user is already at the bottom (scrolling up to
 *     read something earlier no longer yanks them back down)
 *   • the thinking indicator shows neutral placeholder text while a reply is
 *     on its way — it deliberately does not report the server's pipeline
 *     stages, so it never advertises a tool that may not be running
 *   • the answer is followed by a small "SOHAM replied in 2.4s" line
 */

import {useEffect, useMemo, useRef, useState} from 'react';
import {cn} from '@/lib/utils';
import {type Message, type Settings} from '@/lib/types';
import {type VideoPlayback} from '@/lib/chat-video';
import {ChatMessage, type LiveVideo} from './chat-message';
import {ChatAdBreak} from './chat-ad-break';
import {ChatUserMessage} from './chat-user-message';
import {ThinkingIndicator} from './widgets/thinking-indicator';
import {ArrowDown} from 'lucide-react';
import {Button} from '@/components/ui/button';

interface ChatMessagesProps extends React.HTMLAttributes<HTMLDivElement> {
  messages: Message[];
  isLoading?: boolean;
  onRegenerateMessage?: (messageId: string) => void;
  /** A video search was retried inside a message — persist the new result. */
  onVideoSearched?: (messageId: string, playback: VideoPlayback) => void;
  /**
   * The video for the reply that is currently being written.
   *
   * It belongs to the streaming message, not to the composer, so the player is
   * mounted in its final position from the first frame and never has to move
   * when the reply is stored. See the note in chat-panel.tsx.
   */
  liveVideo?: LiveVideo | null;
  /** The current request started from a tap, so sound autoplay is allowed. */
  liveVideoGesture?: boolean;
  liveVideoRetrying?: boolean;
  onVideoRetry?: (query: string) => void;
  settings: Settings;
}

/** Distance from the bottom (px) that still counts as "at the bottom". */
const STICK_THRESHOLD = 96;

export function ChatMessages({
  messages,
  isLoading,
  className,
  onRegenerateMessage,
  onVideoSearched,
  liveVideo,
  liveVideoGesture = false,
  liveVideoRetrying = false,
  onVideoRetry,
  settings,
  ...rest
}: ChatMessagesProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isPinned, setIsPinned] = useState(true);
  const prevCountRef = useRef(messages.length);
  const prevLastRef = useRef<string>('');

  const lastMessage = messages[messages.length - 1];
  const lastContentLength = lastMessage?.content.length ?? 0;

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTo({top: element.scrollHeight, behavior});
  };

  // Track whether the reader is following the bottom of the conversation.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onScroll = () => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
      setIsPinned(distance < STICK_THRESHOLD);
    };
    onScroll();
    element.addEventListener('scroll', onScroll, {passive: true});
    return () => element.removeEventListener('scroll', onScroll);
  }, []);

  // A new message always scrolls down; streaming follows only when pinned.
  useEffect(() => {
    const isNewMessage = messages.length > prevCountRef.current;
    if (isNewMessage) {
      setIsPinned(true);
      const timer = window.setTimeout(() => scrollToBottom(), 60);
      prevCountRef.current = messages.length;
      return () => window.clearTimeout(timer);
    }
    prevCountRef.current = messages.length;
  }, [messages.length]);

  // Follow the growing reply.
  useEffect(() => {
    if (!isLoading || !isPinned) return;
    const frame = window.requestAnimationFrame(() => scrollToBottom('auto'));
    return () => window.cancelAnimationFrame(frame);
  }, [lastContentLength, isLoading, isPinned]);

  // Remember which message was last rendered so a re-render of the same list
  // does not scroll.
  useEffect(() => {
    prevLastRef.current = lastMessage?.id ?? '';
  }, [lastMessage?.id]);

  const lastAssistantId = useMemo(
    () => [...messages].reverse().find(message => message.role === 'assistant')?.id,
    [messages]
  );

  return (
    <div className={cn('relative w-full', className)}>
      <div
        ref={scrollRef}
        // A live log: screen readers announce new turns without stealing
        // focus, which is what a conversation actually is (B.12).
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-label="Conversation"
        className="custom-scrollbar h-full w-full overflow-y-auto overflow-x-hidden scroll-smooth"
        {...rest}
      >
        {/*
          * The column is shared with the composer (`.chat-measure`), so the
          * input bar lines up with the bubbles instead of sitting at its own
          * width. It used to be a fixed 760px — a nice book measure, but in a
          * window with the sidebar open it left a third of the chat empty, and
          * the bubbles were capped AGAIN below (86% then 78%), so an answer used
          * barely half the available width while a wide dead margin sat to its
          * right. The measure now grows with the window up to 1248px.
          */}
        <div className="chat-measure py-4 md:py-6">
          <div className="space-y-4 md:space-y-6">
            {messages.map(message =>
              message.role === 'user' ? (
                <ChatUserMessage key={message.id} message={message} />
              ) : (
                <ChatMessage
                  key={message.id}
                  message={message}
                  settings={settings}
                  isStreaming={Boolean(isLoading) && message.id === lastMessage?.id && message.role === 'assistant'}
                  onRegenerate={
                    message.id === lastAssistantId && onRegenerateMessage
                      ? () => onRegenerateMessage(message.id)
                      : undefined
                  }
                  onVideoSearched={onVideoSearched}
                  /* Only the reply being written carries the live card. Stored
                     messages already have their own video in `message.video`. */
                  liveVideo={
                    liveVideo && message.id === lastAssistantId ? liveVideo : null
                  }
                  liveVideoGesture={liveVideoGesture}
                  liveVideoRetrying={liveVideoRetrying}
                  onVideoRetry={onVideoRetry}
                />
              )
            )}

            {/*
              * One in-conversation unit, after the last message.
              *
              * AdSense's own guidance forbids units inside or beside
              * interactive content, or that a reader could mistake for part of
              * the conversation — so this sits after the list, never beside the
              * composer, and is aria-hidden. `ChatAdBreak` owns the timing: it
              * requests nothing while an answer is streaming, and nothing until
              * the reader scrolls this far, so a reply is never delayed and the
              * list never shifts under a thumb.
              */}
            <ChatAdBreak paused={Boolean(isLoading)} />

            {/* SOHAM is thinking — the reply bubble has not started yet */}
            {isLoading && !(lastMessage?.role === 'assistant' && lastMessage.content.length > 0) && (
              <div className="animate-in fade-in slide-in-from-bottom-2 duration-300">
                {/* No status prop: the indicator shows its own placeholder
                    text and must never echo the server's pipeline stages. */}
                <ThinkingIndicator />
              </div>
            )}
          </div>
          <div className="h-6 w-full" />
        </div>
      </div>

      {/* Jump back to the latest message */}
      {!isPinned && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            setIsPinned(true);
            scrollToBottom();
          }}
          className="absolute bottom-3 left-1/2 h-8 -translate-x-1/2 gap-1.5 rounded-full border border-border/70 px-3 text-xs shadow-md"
        >
          <ArrowDown className="h-3.5 w-3.5" />
          Latest
        </Button>
      )}
    </div>
  );
}
