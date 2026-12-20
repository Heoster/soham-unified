'use client';

import {useState, useEffect, useCallback, useRef} from 'react';
import {type Chat, type Message} from '@/lib/types';
import {readSources} from '@/lib/chat-sources';
import {readNews} from '@/lib/chat-news';
import {EMPTY_REPLY_MESSAGE, emptyReplyPatch} from '@/lib/chat-empty-reply';
import {useAuth} from './use-auth';
import {
  isIDBAvailable,
  idbGetChats,
  idbPutChat,
  idbDeleteChat,
  idbGetMessages,
  idbAddMessage,
  idbDeleteAllUserData,
  type DBChat,
  type DBMessage,
} from '@/lib/indexed-db';

/** Title given to a chat until its first message renames it. */
export const NEW_CHAT_TITLE = 'New Chat';

/**
 * A timestamp that always moves forward.
 *
 * `addMessage` stamps `new Date().toISOString()` when it is called, and the
 * assistant placeholder is added a few synchronous lines after the user's
 * message — so in practice both landed on the **same millisecond**. Messages are
 * read back sorted by `createdAt` alone, which left the order of a question and
 * its answer to the tie-break: transcripts show whole conversations rendering
 * answer-first, and a reload can swap a turn around.
 *
 * Nothing can be inferred from two records that claim the same instant, so make
 * the clock strictly increasing instead. Each turn's reply is now at least 1 ms
 * after its question, and two messages can never share a timestamp — including
 * across a device clock that jumps backwards.
 */
let lastStampMs = 0;

export function nextMessageTimestamp(nowMs: number = Date.now()): string {
  lastStampMs = Math.max(nowMs, lastStampMs + 1);
  return new Date(lastStampMs).toISOString();
}

/** Test hook: forget the last stamp so a case starts from a clean clock. */
export function __resetMessageClockForTests(): void {
  lastStampMs = 0;
}

/**
 * Adopt the newest timestamp already on disk.
 *
 * Without this, a device clock that moved *backwards* since a chat was written
 * would produce new messages that sort before the ones above them — the same
 * answer-above-question symptom by a different route. Loading a chat therefore
 * raises the floor to whatever that chat already contains.
 */
export function adoptMessageTimestamp(iso: string | undefined): void {
  if (!iso) return;
  const ms = Date.parse(iso);
  if (Number.isFinite(ms) && ms > lastStampMs) lastStampMs = ms;
}

function toDBChat(chat: Chat): DBChat {
  return { id: chat.id, userId: chat.userId, title: chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt };
}
function fromDBChat(db: DBChat): Chat {
  return { id: db.id, userId: db.userId, title: db.title, createdAt: db.createdAt, updatedAt: db.updatedAt };
}
function toDBMessage(msg: Message, chatId: string, userId: string): DBMessage {
  return {
    id: msg.id,
    chatId,
    userId,
    role: msg.role,
    content: msg.content,
    createdAt: msg.createdAt,
    modelUsed: msg.modelUsed,
    autoRouted: msg.autoRouted,
    imageUrl: msg.imageUrl,
    imageProvider: msg.imageProvider,
    widgetIntent: msg.widgetIntent,
    clockSync: msg.clockSync,
    attachments: msg.attachments,
    video: msg.video,
    videoSearch: msg.videoSearch,
    sources: msg.sources,
    news: msg.news,
    agentTools: msg.agentTools,
    responseTime: msg.responseTime,
    degradedLayers: msg.degradedLayers,
    identityIssue: msg.identityIssue,
    identityCode: msg.identityCode,
    routeReason: msg.routeReason,
    errorCode: msg.errorCode,
    failed: msg.failed,
  };
}
function fromDBMessage(db: DBMessage): Message {
  return {
    id: db.id,
    role: db.role,
    content: db.content,
    createdAt: db.createdAt,
    modelUsed: db.modelUsed,
    autoRouted: db.autoRouted,
    imageUrl: db.imageUrl,
    imageProvider: db.imageProvider,
    widgetIntent: (db.widgetIntent as Message['widgetIntent']) ?? undefined,
    clockSync: (db.clockSync as Message['clockSync']) ?? undefined,
    attachments: (db.attachments as Message['attachments']) ?? undefined,
    video: (db.video as Message['video']) ?? undefined,
    videoSearch: (db.videoSearch as Message['videoSearch']) ?? undefined,
    // Re-run the reader on the way out: rows come off disk, not the wire, and
    // a stored entry could predate today's rules.
    sources: readSources(db.sources),
    // Same rule as sources: the reader runs again on the way out of disk.
    news: readNews(db.news) ?? undefined,
    agentTools: Array.isArray(db.agentTools)
      ? db.agentTools.filter((tool): tool is string => typeof tool === 'string')
      : undefined,
    responseTime: typeof db.responseTime === 'string' ? db.responseTime : undefined,
    degradedLayers: Array.isArray(db.degradedLayers)
      ? db.degradedLayers.filter((layer): layer is string => typeof layer === 'string')
      : undefined,
    identityIssue:
      db.identityIssue === 'invalid' || db.identityIssue === 'unavailable'
        ? db.identityIssue
        : undefined,
    identityCode: typeof db.identityCode === 'string' ? db.identityCode : undefined,
    routeReason:
      db.routeReason === 'requested' || db.routeReason === 'auto' || db.routeReason === 'fallback'
        ? db.routeReason
        : undefined,
    errorCode: typeof db.errorCode === 'string' ? db.errorCode : undefined,
    failed: db.failed === true ? true : undefined,
  };
}

function isLegacyWelcomeMessage(message: Message): boolean {
  return message.role === 'assistant' && message.content.trim() === 'How can I help you today?';
}

function sortByRecent(chats: Chat[]): Chat[] {
  return [...chats].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

/**
 * Repair replies that were saved before the empty-answer guard existed.
 *
 * A stored assistant turn with no text, no image and no video used to load as
 * an empty bubble with working action buttons and, often, a citation for an
 * answer that was never written. The guard in chat-panel.tsx stops new ones;
 * this fixes the ones already on disk, without touching the record — the
 * message is patched in memory on the way out.
 */
function repairEmptyReply(message: Message): Message {
  if (emptyReplyPatch(message)) {
    return {
      ...message,
      content: EMPTY_REPLY_MESSAGE,
      failed: true,
      // A citation for a reply that does not exist is a claim the answer was
      // written and merely hidden.
      sources: undefined,
    };
  }
  return message;
}

async function loadChatMessages(chatId: string): Promise<Message[]> {
  const dbMsgs = await idbGetMessages(chatId);
  const loaded = dbMsgs
    .map(fromDBMessage)
    .filter(msg => !isLegacyWelcomeMessage(msg))
    .map(repairEmptyReply);
  // New turns must sort after everything already in this chat.
  for (const message of loaded) adoptMessageTimestamp(message.createdAt);
  return loaded;
}

/**
 * Whether a saved chat might have no messages. Every message moves `updatedAt`
 * forward, so an untouched chat still has `updatedAt === createdAt`. Chats
 * titled "New Chat" are checked too: an older bug could save a chat that had
 * messages back under that title. Each candidate is confirmed against
 * IndexedDB before it is treated as empty.
 */
function mightBeEmpty(chat: Chat): boolean {
  return chat.updatedAt === chat.createdAt || chat.title === NEW_CHAT_TITLE;
}

export function useChatHistory() {
  const {user} = useAuth();
  const userId = user?.uid;

  const [chats, setChats] = useState<Chat[]>([]);
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [activeChatId, setActiveChatIdState] = useState<string>('');
  const [isLoaded, setIsLoadedState] = useState(false);
  const loadedChatIds = useRef<Set<string>>(new Set());

  // Mirrors of the state above, updated in the same call as the state. They
  // let callbacks read the latest values: two quick "new chat" calls cannot
  // both create a chat, and saves never write an outdated title.
  const chatsRef = useRef<Chat[]>([]);
  const messagesRef = useRef<Record<string, Message[]>>({});
  const activeChatIdRef = useRef('');
  const isLoadedRef = useRef(false);

  const commitChats = useCallback((next: Chat[]) => {
    chatsRef.current = next;
    setChats(next);
  }, []);
  const commitMessages = useCallback((next: Record<string, Message[]>) => {
    messagesRef.current = next;
    setMessages(next);
  }, []);
  const setActiveChatId = useCallback((chatId: string) => {
    activeChatIdRef.current = chatId;
    setActiveChatIdState(chatId);
  }, []);
  const setIsLoaded = useCallback((loaded: boolean) => {
    isLoadedRef.current = loaded;
    setIsLoadedState(loaded);
  }, []);

  /** True when a chat's messages are loaded and there are none. */
  const isChatEmpty = useCallback((chatId: string) => {
    return loadedChatIds.current.has(chatId) && (messagesRef.current[chatId]?.length ?? 0) === 0;
  }, []);

  // Load chats from IndexedDB on mount / user change
  useEffect(() => {
    if (!isIDBAvailable() || !userId) {
      setIsLoaded(true);
      return;
    }
    let cancelled = false;
    setIsLoaded(false);
    loadedChatIds.current = new Set();
    commitChats([]);
    commitMessages({});
    setActiveChatId('');

    (async () => {
      try {
        const saved = sortByRecent((await idbGetChats(userId)).map(fromDBChat));
        const loadedMessages: Record<string, Message[]> = {};
        for (const chat of saved) {
          if (mightBeEmpty(chat)) loadedMessages[chat.id] = await loadChatMessages(chat.id);
        }
        if (cancelled) return;

        // Earlier versions saved a blank chat on every visit. Keep the newest
        // untitled empty chat and delete the other ones. A chat is only
        // deleted if it never received a message (unchanged timestamp) and
        // has no saved messages. Renamed chats stay.
        const extraBlankIds = new Set(
          saved
            .filter(chat =>
              chat.title === NEW_CHAT_TITLE &&
              chat.updatedAt === chat.createdAt &&
              loadedMessages[chat.id]?.length === 0
            )
            .slice(1)
            .map(chat => chat.id)
        );
        extraBlankIds.forEach(id => {
          delete loadedMessages[id];
          idbDeleteChat(id).catch(console.warn);
        });
        const kept = saved.filter(chat => !extraBlankIds.has(chat.id));

        // Open the most recent chat.
        const recent = kept[0];
        if (recent && !loadedMessages[recent.id]) {
          loadedMessages[recent.id] = await loadChatMessages(recent.id);
        }
        if (cancelled) return;

        loadedChatIds.current = new Set(Object.keys(loadedMessages));
        commitChats(kept);
        commitMessages(loadedMessages);
        setActiveChatId(recent?.id ?? '');
        setIsLoaded(true);
      } catch (err) {
        console.warn('[useChatHistory] load failed:', err);
        if (!cancelled) setIsLoaded(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId, commitChats, commitMessages, setActiveChatId, setIsLoaded]);

  // Load messages for active chat when it changes
  useEffect(() => {
    if (!activeChatId || !isIDBAvailable() || loadedChatIds.current.has(activeChatId)) return;
    loadChatMessages(activeChatId).then((msgs) => {
      loadedChatIds.current.add(activeChatId);
      commitMessages({ ...messagesRef.current, [activeChatId]: msgs });
    }).catch(console.warn);
  }, [activeChatId, commitMessages]);

  /**
   * Opens an empty chat. If one already exists, it is reopened (the current
   * chat first, then the most recent empty one) instead of adding another.
   */
  const createNewChat = useCallback(() => {
    // Saved chats are still loading. Loading opens a chat when it finishes.
    if (!isLoadedRef.current) return;

    if (activeChatIdRef.current && isChatEmpty(activeChatIdRef.current)) return;

    const emptyChat = sortByRecent(chatsRef.current).find(chat => isChatEmpty(chat.id));
    if (emptyChat) {
      setActiveChatId(emptyChat.id);
      return;
    }

    const ownerId = userId ?? 'guest';
    const now = new Date().toISOString();
    const newChat: Chat = { id: crypto.randomUUID(), userId: ownerId, title: NEW_CHAT_TITLE, createdAt: now, updatedAt: now };

    loadedChatIds.current.add(newChat.id);
    commitChats([newChat, ...chatsRef.current]);
    commitMessages({ ...messagesRef.current, [newChat.id]: [] });
    setActiveChatId(newChat.id);

    if (isIDBAvailable()) {
      idbPutChat(toDBChat(newChat)).catch(console.warn);
    }
  }, [userId, isChatEmpty, commitChats, commitMessages, setActiveChatId]);

  // Make sure there is a chat to type into once loading has finished, and
  // again after the last chat is deleted.
  useEffect(() => {
    if (isLoaded && chats.length === 0) createNewChat();
  }, [isLoaded, chats.length, createNewChat]);

  const addMessage = useCallback(
    (chatId: string, message: Omit<Message, 'id' | 'createdAt'>, newTitle?: string, skipPersist = false) => {
      const ownerId = userId ?? 'guest';
      const now = nextMessageTimestamp();
      const newMsg: Message = { ...message, id: crypto.randomUUID(), createdAt: now };

      // Optimistic UI update
      commitMessages({ ...messagesRef.current, [chatId]: [...(messagesRef.current[chatId] || []), newMsg] });
      let updatedChat: Chat | undefined;
      commitChats(chatsRef.current.map(c => {
        if (c.id !== chatId) return c;
        updatedChat = { ...c, title: newTitle ?? c.title, updatedAt: now };
        return updatedChat;
      }));

      if (isIDBAvailable()) {
        // Streaming placeholders (empty assistant messages) are saved by
        // finalizeMessage() once the reply is complete.
        if (!skipPersist) {
          idbAddMessage(toDBMessage(newMsg, chatId, ownerId)).catch(console.warn);
        }
        // Save the title and timestamp from the latest state.
        if (updatedChat) {
          idbPutChat(toDBChat(updatedChat)).catch(console.warn);
        }
      }

      return newMsg.id;
    },
    [userId, commitChats, commitMessages]
  );

  /**
   * Patch an existing message in-place (used for streaming token accumulation).
   * Does NOT persist to IndexedDB — call finalizeMessage() when the stream is done.
   */
  const updateMessage = useCallback(
    (
      chatId: string,
      messageId: string,
      patch: Partial<
        Pick<
          Message,
          | 'content'
          | 'modelUsed'
          | 'autoRouted'
          | 'imageUrl'
          | 'imageProvider'
          | 'widgetIntent'
          | 'clockSync'
          | 'attachments'
          | 'video'
          | 'videoSearch'
          | 'sources'
          | 'news'
          | 'agentTools'
          | 'responseTime'
          | 'degradedLayers'
          | 'identityIssue'
          | 'identityCode'
          | 'routeReason'
          | 'errorCode'
          | 'failed'
        >
      >
    ) => {
      const msgs = messagesRef.current[chatId];
      if (!msgs) return;
      commitMessages({
        ...messagesRef.current,
        [chatId]: msgs.map(m => m.id === messageId ? { ...m, ...patch } : m),
      });
    },
    [commitMessages]
  );

  /**
   * Persist a streamed message to IndexedDB once the stream is complete.
   * idbAddMessage upserts, so this works whether or not the message was saved before.
   */
  const finalizeMessage = useCallback(
    (chatId: string, messageId: string) => {
      const ownerId = userId ?? 'guest';
      const msg = messagesRef.current[chatId]?.find(m => m.id === messageId);
      if (msg && isIDBAvailable()) {
        idbAddMessage(toDBMessage(msg, chatId, ownerId)).catch(console.warn);
      }
    },
    [userId]
  );

  const deleteChat = useCallback((chatId: string) => {
    commitChats(chatsRef.current.filter(c => c.id !== chatId));
    const remaining = { ...messagesRef.current };
    delete remaining[chatId];
    commitMessages(remaining);
    if (activeChatIdRef.current === chatId) setActiveChatId('');
    loadedChatIds.current.delete(chatId);
    if (isIDBAvailable()) idbDeleteChat(chatId).catch(console.warn);
  }, [commitChats, commitMessages, setActiveChatId]);

  const renameChat = useCallback((chatId: string, newTitle: string) => {
    let renamed: Chat | undefined;
    commitChats(chatsRef.current.map(c => {
      if (c.id !== chatId) return c;
      renamed = { ...c, title: newTitle };
      return renamed;
    }));
    if (renamed && isIDBAvailable()) idbPutChat(toDBChat(renamed)).catch(console.warn);
  }, [commitChats]);

  const deleteAllUserChats = useCallback(() => {
    commitChats([]);
    commitMessages({});
    setActiveChatId('');
    loadedChatIds.current.clear();
    if (isIDBAvailable() && userId) idbDeleteAllUserData(userId).catch(console.warn);
  }, [userId, commitChats, commitMessages, setActiveChatId]);

  const exportChat = useCallback((chatId: string) => {
    const chat = chats.find(c => c.id === chatId);
    if (!chat) return null;
    return { chat, messages: messages[chatId] || [] };
  }, [chats, messages]);

  const activeChat = chats.find(c => c.id === activeChatId);
  const activeChatMessages = messages[activeChatId] || [];

  return {
    chats: sortByRecent(chats),
    activeChat,
    activeChatId,
    setActiveChatId,
    activeChatMessages,
    isLoaded,
    createNewChat,
    addMessage,
    updateMessage,
    finalizeMessage,
    deleteChat,
    renameChat,
    deleteAllUserChats,
    exportChat,
  };
}
