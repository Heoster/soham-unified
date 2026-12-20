'use client';

import {type Chat, type Settings, type Message, type MessageAttachment, type MessageSource, type MessageNews} from '@/lib/types';
import {readSources} from '@/lib/chat-sources';
import {readNews} from '@/lib/chat-news';
import {ChatInput} from '@/components/chat/chat-input';
import {ChatMessages} from '@/components/chat/chat-messages';
import {StarterPrompts} from '@/components/chat/example-prompts';
import {useState, useRef, useEffect, useCallback} from 'react';
import {useAuth} from '@/hooks/use-auth';
import {useAccountScope, trackRequest} from '@/lib/account-scope';
import {buildMemoryPayload, sessionHeaders, type MemoryPayloadItem} from '@/lib/device-memory-sync';
import type {DBMemoryEntry} from '@/lib/indexed-db';
import {hybridTTS} from '@/lib/hybrid-tts';
import {VoiceFilter} from '@/lib/voice-filter';
import {cleanResponseHeaders} from '@/lib/chat-markdown';
import {greetingForHour} from '@/lib/chat-greeting';
import {emptyReplyPatch} from '@/lib/chat-empty-reply';
import {
  detectWidgetIntent,
  toStoredIntent,
  type WidgetIntent,
} from '@/lib/chat-widgets';
import {fetchSohamServerTime, sohamTimeContext} from '@/lib/soham-time';
import {useUserMemory} from '@/hooks/use-user-memory';
import {
  playQueryFromMessage,
  readVideoPayload,
  toStoredVideo,
  type VideoPlayback,
  asRecord,
} from '@/lib/chat-video';
import {StreamStatus} from '@/components/chat/widgets/thinking-indicator';
import {resolvePlayQuery} from '@/lib/chat-video-query';
import {searchVideo as searchVideoFor} from '@/lib/video-search';
import {useSohamClock} from '@/hooks/use-soham-clock';

interface ChatPanelProps {
  chat: Chat;
  settings: Settings;
  messages: Message[];
  addMessage: (
    chatId: string,
    message: Omit<Message, 'id' | 'createdAt'>,
    newTitle?: string,
    skipPersist?: boolean,
  ) => string;
  updateMessage: (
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
  ) => void;
  finalizeMessage: (chatId: string, messageId: string) => void;
  /** Text to put in the message box when the panel opens (not sent). */
  initialDraft?: string | null;
  /** Called once `initialDraft` has been put in the message box. */
  onInitialDraftUsed?: () => void;
}

// ── SSE event types ────────────────────────────────────────────────────────────
interface SSEEvent {
  type: 'status' | 'token' | 'done' | 'error' | 'image' | 'play' | 'sources' | 'news' | 'tools';
  text?: string;
  url?: string;
  provider?: string;
  modelUsed?: string;
  autoRouted?: boolean;
  responseTime?: string;
  /** `sources` event — research URLs behind the answer. */
  sources?: Array<{title?: string; url?: string; tool?: string}>;
  /** `news` event — structured headlines (see server core/news-digest.ts). */
  news?: unknown;
  /** `tools` event — Groq builtin tool names (strings, not research URLs). */
  toolsUsed?: Array<{tool?: string; ok?: boolean; output?: string; data?: Record<string, unknown>}> | string[];
  /** `done` — tools the agent ran, and which planner chose them. */
  agentTools?: string[];
  /** `done` — 'model' | 'fallback'. Dev-only; never shown to users. */
  agentPlannedBy?: string;
  /** `done` — data layers that failed this turn. */
  degradedLayers?: string[];
  /** `done` — why a sign-in could not be checked ('invalid' | 'unavailable'). */
  identityIssue?: 'invalid' | 'unavailable';
  /** `done` — the precise cause (PROJECT_MISMATCH, TOKEN_EXPIRED, …). */
  identityCode?: string;
  /** `done` — why this model answered ('requested' | 'auto' | 'fallback'). */
  routeReason?: 'requested' | 'auto' | 'fallback';
  /** `error` — machine code behind a failed turn (e.g. STREAM_FAILED). */
  code?: string;
  /**
   * Video playback fields. The backend emits these on a `play` event before
   * the model has finished writing, so the player can mount immediately.
   */
  ok?: boolean;
  query?: string;
  video?: Record<string, unknown> | null;
  candidates?: Array<Record<string, unknown>>;
  message?: string;
  data?: Record<string, unknown>;
}

/**
 * Ask Firebase for a fresh ID token after a turn the server could not verify.
 *
 * A stale or skewed token is the common cause, and the client already knows how
 * to renew one — it just never got the chance: the middleware degrades an
 * unverifiable request to an anonymous 200 instead of a 401, so the refresh in
 * `soham-fetch` never fires. This closes that loop without making the outage
 * worse: if the token was not the problem, a refresh costs one request and the
 * next turn degrades the same way, exactly as before.
 *
 * Throttled because a persistent misconfiguration would otherwise burn a token
 * refresh on every single reply.
 */
const IDENTITY_REFRESH_INTERVAL_MS = 5 * 60_000;
let lastIdentityRefreshMs = 0;
/** The console line about identity is worth saying once per page, not per turn. */
let identityDegradedLogged = false;
/**
 * Whether the server has recently proved it can verify this user.
 *
 * Starts optimistic — most sessions are fine — and is cleared the moment a turn
 * comes back degraded or a private call is refused. It exists so a broken
 * verifier stops being hammered: `/memory` fails closed, so every reply after
 * the first would otherwise add a 503 to the console for no benefit.
 */
let identityVerifiedThisSession = true;

/**
 * Keep one turn's facts in this browser's own store.
 *
 * Used for anonymous visitors, for a signed-in user whose token could not be
 * verified, and as the fallback when the account route refuses mid-conversation
 * — the three cases where the server cannot own the memory. Nothing here is
 * stored server-side; the browser keeps the result.
 */
async function keepTurnOnDevice(input: {
  userMessage: string;
  assistantResponse: string;
  memories: ReadonlyArray<Pick<DBMemoryEntry, 'content' | 'category' | 'enabled'>>;
}): Promise<number> {
  const {buildMemoryPayload: buildPayload, syncFinishedTurn} = await import('@/lib/device-memory-sync');
  const {storeDeviceMemories} = await import('@/lib/device-memory');
  /*
   * One call does three things the separate extract route could not: it
   * extracts, it merges what it found against the list this browser already
   * has (so "prefers short answers" does not accumulate once per turn), and it
   * warms the server's session scratchpad, which is what keeps a reload from
   * blanking the conversation.
   */
  const merged = await syncFinishedTurn({
    userMessage: input.userMessage,
    assistantResponse: input.assistantResponse,
    memories: buildPayload(input.memories),
  });
  if (!merged) return 0;

  const known = new Set(input.memories.map(memory => memory.content.trim().toLowerCase()));
  const fresh = merged.filter(memory => !known.has(memory.content.trim().toLowerCase()));
  if (fresh.length === 0) return 0;
  return storeDeviceMemories(fresh);
}

function refreshIdentityAfterDegradedTurn(user: {getIdToken: (force?: boolean) => Promise<string>} | null): void {
  if (!user) return;
  const now = Date.now();
  if (now - lastIdentityRefreshMs < IDENTITY_REFRESH_INTERVAL_MS) return;
  lastIdentityRefreshMs = now;
  void user.getIdToken(true).then(
    () => console.info('[Identity] Token refreshed after an unverified turn'),
    () => {},
  );
}

/**
 * Typewriter for streamed text.
 *
 * The server sends whole words or sentences at a time, so a reply lands in
 * lumps. This reveals the text steadily instead, so it reads like someone
 * typing. It never falls behind a fast stream: the larger the backlog, the
 * more letters are released per step, and `finish()` prints the rest at once
 * the moment the stream ends.
 */
function createTypewriter(render: (text: string) => void) {
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // ~20 steps a second: reads as typing, and cheap enough to re-parse a
  // markdown reply at that rate.
  const STEP_MS = 50;

  let full = '';
  let shown = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = () => {
    timer = null;
    const backlog = full.length - shown;
    if (backlog <= 0) return;
    // Two characters minimum; more when a big chunk is waiting, so even a
    // burst leaves the screen within a few steps.
    const step = Math.max(2, Math.ceil(backlog / 12));
    shown = Math.min(full.length, shown + step);
    render(full.slice(0, shown));
    if (shown < full.length) timer = setTimeout(tick, STEP_MS);
  };

  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  return {
    /** Queue streamed text; the reveal is scheduled if it is not running. */
    push(chunk: string) {
      full += chunk;
      if (reducedMotion) {
        shown = full.length;
        render(full);
        return;
      }
      if (timer === null) timer = setTimeout(tick, STEP_MS);
    },
    /** Everything received so far, including text not yet on screen. */
    get text() {
      return full;
    },
    /** Show the rest immediately — a finished reply should not keep typing. */
    finish() {
      stop();
      shown = full.length;
      render(full);
    },
    /** Stop without rendering the rest (request aborted or failed). */
    cancel() {
      stop();
    },
  };
}

/**
 * Stream from /api/chat-stream via SSE.
 * Calls onToken for each token, onStatus for pipeline stage labels,
 * and resolves with final metadata when done.
 */
async function streamFromBackend(
  message: string,
  history: Array<{role: 'user' | 'assistant'; content: string}>,
  settings: Settings,
  userId: string | undefined,
  signal: AbortSignal,
  onToken: (token: string) => void,
  onStatus: (status: string) => void,
  attachments?: MessageAttachment[],
  onVideo?: (playback: VideoPlayback) => void,
  memory?: MemoryPayloadItem[],
): Promise<{
  modelUsed?: string;
  autoRouted?: boolean;
  imageUrl?: string;
  imageProvider?: string;
  imageText?: string;
  video?: VideoPlayback | null;
  sources?: MessageSource[];
  news?: MessageNews;
  agentTools?: string[];
  responseTime?: string;
  degradedLayers?: string[];
  identityIssue?: 'invalid' | 'unavailable';
  identityCode?: string;
  routeReason?: 'requested' | 'auto' | 'fallback';
  error?: string;
  errorCode?: string;
}> {
  // SOHAM runs on IST: the clock travels with every request so the model can
  // answer time questions from it instead of guessing.
  //
  // Attachments travel as their own field. They are deliberately NOT written
  // into the message text: this string is also what gets saved as the user's
  // message and scanned by the backend's intent/tool detection, so a file name
  // there could change which answer comes back.
  /*
   * Only the clock is glued onto the message now.
   *
   * Memory used to live here too, as a `USER_MEMORY` trailer that the backend
   * stripped before the prompt — so the model never saw it, and answered "I
   * don't keep anything about you", which was true from where it stood. The
   * facts now travel in the `memory` field below as data: bounded, sanitised and
   * framed by the server, and never stored there.
   */
  const messageWithClock = `${message}\n\n${sohamTimeContext()}`;

  // Local development without the Express backend: /api/chat-demo streams a
  // realistic answer (clock, timer, code, chart) when CHAT_DEMO=true.
  //
  // The flag is read at build time, so it is fixed for the life of a build and
  // a production build (NODE_ENV=production) never takes this branch, whatever
  // the environment says. /api/chat-demo gates itself the same way, twice.
  const demoMode =
    process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_CHAT_DEMO === 'true';

  /*
   * `userId` is no longer sent.
   *
   * The backend derives the owner from the signed-in user's ID token and checks
   * any `userId` it is given against it (403 USER_ID_MISMATCH). Sending the uid
   * was never proof of anything — it is a string the caller can type — so the
   * field is gone and the token does the work. A signed-out visitor therefore
   * gets anonymous chat: stateless, with no profile, documents or history.
   */
  const payload: Record<string, unknown> = {
    message: messageWithClock,
    history,
    /*
     * The device's memory as data, not as prose.
     *
     * Omitted entirely when memory is switched off, so "off" means off: the
     * facts never leave the device rather than travelling and being ignored.
     */
    ...(memory && memory.length > 0 ? {memory} : {}),
    settings: {
      model: settings.model,
      tone: settings.tone,
      technicalLevel: settings.technicalLevel,
    },
    // The raw image data stays in the browser: it is already in the chat. The
    // model is told a picture was attached, by name and type, so it can refer
    // to it; the message text says what to do with it.
    attachments: attachments?.map(attachment => ({
      name: attachment.name,
      type: attachment.type,
      sizeBytes: attachment.sizeBytes,
    })),
  };

  /*
   * Native `EventSource` cannot set headers, so the stream is read with
   * `fetch()` and a reader below. `sohamFetch` attaches the ID token and
   * refreshes it once on 401; it preserves the response body as a stream, which
   * is what keeps tokens arriving as the model emits them.
   *
   * Signed out, the call is explicitly anonymous rather than failing: anonymous
   * chat is a real feature, not an error state.
   */
  const {sohamFetch} = await import('@/lib/soham-fetch');
  const res = demoMode
    ? await fetch('/api/chat-demo', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...sessionHeaders()},
        body: JSON.stringify(payload),
        signal,
      })
    : await sohamFetch('/chat/stream', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...sessionHeaders()},
        body: JSON.stringify(payload),
        signal,
      }, {requireUser: Boolean(userId)});

  if (!res.ok || !res.body) {
    return {error: `HTTP ${res.status}`};
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let meta: ReturnType<typeof streamFromBackend> extends Promise<infer T> ? T : never = {};
  // The video search can land before the model has finished, so the card is
  // reported as soon as it arrives rather than at the end of the stream.
  let video: VideoPlayback | null = null;
  // Sources arrive once per turn, before tokens. Kept even if an `error`
  // follows, so a partial answer still shows where it came from.
  let sources: MessageSource[] = [];
  // Headlines arrive once per turn, like sources. Kept separately because they
  // are rendered differently (cards with a publisher and an age, not links).
  let news: MessageNews | null = null;

  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        try {
          const event = JSON.parse(line.slice(6)) as SSEEvent;

          switch (event.type) {
            case 'token':
              if (event.text) onToken(event.text);
              break;
            case 'status':
              if (event.text) onStatus(event.text);
              break;
            case 'image':
              meta = {
                ...meta,
                imageUrl: event.url,
                imageProvider: event.provider,
                imageText: event.text,
              };
              break;
            case 'sources': {
              // {type:'sources', sources:[{title,url,tool}]} — deduped and
              // capped by the backend, re-checked in readSources.
              const read = readSources(event.sources);
              if (read.length) sources = read;
              break;
            }
            case 'news': {
              // {type:'news', news:{query, fetchedAt, items:[{title,url,publisher,publishedAt}]}}
              // Re-checked by readNews: a malformed row must not reach the DOM.
              const read = readNews(event.news);
              if (read) news = read;
              break;
            }
            case 'tools':
              // Groq builtin names. Dev-only in the UI (B.7), so they are
              // carried on the result but never rendered as user-facing chips.
              break;
            case 'play': {
              // {type:'play', ok, query, video, candidates}
              const playback = readVideoPayload({
                ok: event.ok,
                query: event.query ?? '',
                video: event.video,
                candidates: event.candidates,
                message: event.message,
              });
              if (playback) {
                video = playback;
                onVideo?.(playback);
              }
              break;
            }
            case 'done':
              meta = {
                ...meta,
                modelUsed: event.modelUsed,
                autoRouted: event.autoRouted,
                agentTools: Array.isArray(event.agentTools) ? event.agentTools.filter(Boolean) : undefined,
                responseTime: event.responseTime,
                degradedLayers: Array.isArray(event.degradedLayers) && event.degradedLayers.length
                  ? event.degradedLayers.filter(Boolean)
                  : undefined,
                identityIssue: event.identityIssue,
                identityCode: event.identityCode,
                routeReason: event.routeReason,
              };
              // A non-streaming reply reports its tools instead of a `play`
              // event: scan toolsUsed[] for the video tool and mount the same
              // card.
              const usedList = Array.isArray(event.toolsUsed)
                ? event.toolsUsed.filter(
                    (tool): tool is {tool?: string; ok?: boolean; output?: string; data?: Record<string, unknown>} =>
                      typeof tool === 'object' && tool !== null,
                  )
                : [];
              if (usedList.length) {
                const playTool = usedList.find(tool => tool.tool === 'play_video');
                if (playTool) {
                  /*
                   * `data` is documented as an object, but a tool runner is free
                   * to serialise its result, and spreading a STRING produces
                   * `{0:'{',1:'"',…}` — one numeric key per character — which
                   * silently discards every field. Unwrap first, then spread.
                   */
                  const data = asRecord(playTool.data);
                  const playback = readVideoPayload({
                    ok: playTool.ok,
                    query: '',
                    video: (data?.video ?? null) as Record<string, unknown> | null,
                    candidates: (data?.candidates ?? []) as Array<Record<string, unknown>>,
                    message: playTool.output,
                    ...(data ?? {}),
                  });
                  if (playback) {
                    video = playback;
                    onVideo?.(playback);
                  }
                }
              }
              break;
            case 'error':
              return {
                error: event.text ?? 'Unknown error',
                // The code is what makes a failed turn diagnosable later: the
                // sentence alone cannot tell a rate limit from a provider outage.
                errorCode: event.code,
                sources,
                news: news ?? undefined,
                ...meta,
              };
          }
        } catch {
          // malformed chunk — skip
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return {...meta, video, sources: sources.length ? sources : undefined, news: news ?? undefined};
}

/**
 * The four capability chips on the empty screen (B.10). Clicking one puts the
 * text in the composer; it never sends, so the user stays in control.
 */
export function ChatPanel({
  chat,
  settings,
  messages,
  addMessage,
  updateMessage,
  finalizeMessage,
  initialDraft,
  onInitialDraftUsed,
}: ChatPanelProps) {
  const [isLoadingFromAI, setIsLoadingFromAI] = useState(false);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  /**
   * Whether the backend has reported any pipeline activity. The stage NAMES
   * are deliberately not stored: the UI shows placeholder text now, and
   * keeping the strings around only invited them back onto the screen.
   */
  const [isPipelineActive, setIsPipelineActive] = useState(false);
  const [buildIntent, setBuildIntent] = useState<WidgetIntent | null>(null);
  /**
   * The video card for the reply being written. It is separate from the
   * message so it can appear the moment the backend names a video — seconds
   * before the model finishes its answer — and it is written onto the message
   * when the reply is finalized.
   */
  const [videoPlayback, setVideoPlayback] = useState<VideoPlayback | null>(null);
  const [videoRetrying, setVideoRetrying] = useState(false);
  const [videoQuery, setVideoQuery] = useState('');
  const [videoFailed, setVideoFailed] = useState(false);
  /**
   * Did the message go out on a real tap or key press? Browsers allow sound
   * only when playback starts inside that activation window — a request fired
   * from a timer or a page load does not — so the card is told which it was.
   */
  const lastGestureAt = useRef(0);
  const [sentFromGesture, setSentFromGesture] = useState(true);

  useEffect(() => {
    const mark = () => {
      lastGestureAt.current = Date.now();
    };
    window.addEventListener('pointerdown', mark, {capture: true, passive: true});
    window.addEventListener('keydown', mark, {capture: true});
    return () => {
      window.removeEventListener('pointerdown', mark, {capture: true});
      window.removeEventListener('keydown', mark, {capture: true});
    };
  }, []);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const {user} = useAuth();

  /*
   * A value that changes with the signed-in account.
   *
   * Mounting it aborts every in-flight request when the account changes, so a
   * stream started by the previous user stops instead of writing their answer
   * onto the new user's screen. See `account-scope.ts` for why the backend
   * cannot do this for us.
   */
  useAccountScope(user?.uid);
  const clock = useSohamClock();
  const {memories} = useUserMemory(user?.uid);
  /**
   * Memory in a ref as well as in state.
   *
   * handleSendMessage is a useCallback with a deliberately narrow dependency
   * list; reading `memories` directly would make every memory edit rebuild the
   * send handler. A ref keeps the video-query resolution reading the latest
   * entries without touching that list.
   */
  const memoriesRef = useRef(memories);
  memoriesRef.current = memories;
  const istTime = clock.time;
  const clockRef = useRef(clock);
  clockRef.current = clock;

  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const isLoading = isLoadingFromAI || isSpeaking;

  // A suggestion the user wants to edit before sending. A new object each
  // time, so picking the same suggestion twice still refills the box.
  const [draft, setDraft] = useState<{text: string; id: number} | null>(null);
  const handleEditPrompt = useCallback((text: string) => {
    setDraft({text, id: Date.now()});
  }, []);

  // A prompt picked on the home page arrives here and waits in the message box.
  useEffect(() => {
    if (!initialDraft) return;
    setDraft({text: initialDraft, id: Date.now()});
    onInitialDraftUsed?.();
  }, [initialDraft, onInitialDraftUsed]);

  // The greeting follows SOHAM's IST clock, not the device's timezone.
  /**
   * One video search. Returns the playback instead of only setting it, so a
   * caller can decide what to do with the result — the memory-corrected search
   * below needs to swap it onto a message that is already finalized.
   */
  const searchVideo = useCallback((query: string) => searchVideoFor(query), []);

  /**
   * Runs the video search again through /api/ai/play-video. Used by the retry
   * button on a failure card, including one reloaded from history — the stream
   * that produced it is long gone by then.
   */
  const retryVideo = useCallback(
    async (query: string) => {
      const text = query.trim();
      if (!text) return;
      setVideoRetrying(true);
      setVideoQuery(text);
      setVideoPlayback(null);
      const playback = await searchVideo(text);
      setVideoPlayback(playback);
      setVideoRetrying(false);
    },
    [searchVideo],
  );

  /** A retried video search finished: keep the result on the message. */
  const handleVideoSearched = useCallback(
    (messageId: string, playback: VideoPlayback) => {
      const retryQuery = playback.query.trim();
      updateMessage(chat.id, messageId, {
        video: playback.ok ? toStoredVideo(playback) : undefined,
        videoSearch:
          playback.ok || !retryQuery ? undefined : {query: retryQuery, failed: true},
      });
    },
    [chat.id, updateMessage],
  );

  const handleSendMessage = useCallback(
    async (messageContent: string, attachments?: MessageAttachment[]) => {
      if (isLoading || !user) return;

      // Cancel any in-flight request
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      // Registered so an account change aborts this stream, not just a
      // later send from this screen.
      const untrack = trackRequest(controller);
      controller.signal.addEventListener('abort', untrack, {once: true});

      // What the reply should carry: an IST clock, a timer, code with a live
      // preview, a chart… Decided once here and saved with the message, so the
      // widget is still there after a reload.
      const intent: WidgetIntent = detectWidgetIntent(messageContent);
      const storedIntent = toStoredIntent(intent);

      setIsLoadingFromAI(true);
      setIsPipelineActive(false);
      setIsGeneratingImage(intent.image);
      setBuildIntent(intent);

      // "play Kesariya" — show the searching card at once: a Jina + YouTube
      // search takes seconds, and a dead chat is worse than a skeleton.
      const askedToPlay = playQueryFromMessage(messageContent);
      /*
       * "play my favourite song" is a question only memory can answer. The
       * model has the USER_MEMORY block and will reply "Playing Sapphire by Ed
       * Sheeran" — but the backend's video search runs on the literal words in
       * the message, so it plays whatever matches "my favorite song" and the
       * reply names one thing above a player showing another.
       *
       * Resolving here gives the search the same subject the reply will name.
       * The entry is used only when the reference is vague AND memory has
       * something specific; otherwise the original phrase stands.
       */
      const resolvedPlay = askedToPlay
        ? resolvePlayQuery(askedToPlay, memoriesRef.current)
        : null;
      // A tap lasts a few seconds in the browser: inside that window the video
      // may start with sound, outside it the card offers one tap instead.
      setSentFromGesture(Date.now() - lastGestureAt.current < 5000);
      /*
       * Clear the previous reply's card before the new placeholder exists.
       *
       * `videoQuery` is deliberately NOT set here. The card renders inside the
       * streaming message, and that message is created a few lines below — so a
       * query set now would have nowhere to draw itself and would just leak
       * into whichever message renders next. It is set with the placeholder
       * instead.
       */
      setVideoPlayback(null);
      setVideoFailed(false);
      setVideoQuery('');

      const isNewChat = messages.length === 0;
      const newTitle = isNewChat
        ? messageContent.substring(0, 30) + (messageContent.length > 30 ? '...' : '')
        : undefined;

      // Add user message immediately, with its attachments and chips
      addMessage(chat.id, {
        role: 'user',
        content: messageContent,
        widgetIntent: storedIntent,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
      }, newTitle);

      // Build history
      const historyMessages = messages.map(({role, content}) => ({role, content}));
      const firstUserIndex = historyMessages.findIndex(m => m.role === 'user');
      const filteredHistory = firstUserIndex >= 0 ? historyMessages.slice(firstUserIndex) : [];
      const updatedHistory = [
        ...filteredHistory,
        {role: 'user' as const, content: messageContent},
      ];

      // The chat screen already keeps an IST clock; reuse its server offset so
      // a clock reply is stamped with server time (and sync only if needed).
      const liveClock = clockRef.current;
      const clockRequest = liveClock.needsSync
        ? fetchSohamServerTime().catch(() => null)
        : Promise.resolve(
            liveClock.source === 'server'
              ? {offsetMs: liveClock.offsetMs, source: 'server' as const, roundTripMs: 0, time: liveClock.time}
              : null
          );

      // Add a placeholder assistant message — we'll stream tokens into it
      // skipPersist=true so the empty placeholder is never written to IndexedDB
      const placeholderId = addMessage(chat.id, {
        role: 'assistant',
        content: '',
        widgetIntent: storedIntent,
      }, undefined, true);

      /*
       * Now the searching card has a home: it renders inside this message.
       *
       * Setting the query in the same tick as the placeholder means the card
       * mounts once, in the message where it will stay, and the player it
       * creates after the search is never unmounted. Previously the card lived
       * in the composer and was re-created here when the reply finished — which
       * is what restarted the video from 0:00.
       */
      setVideoQuery(resolvedPlay ?? askedToPlay ?? '');

      const startedAt = Date.now();
      // The reply is written into the placeholder a few characters at a time,
      // so it looks typed rather than pasted in whole chunks.
      const typewriter = createTypewriter(text => {
        updateMessage(chat.id, placeholderId, {content: text});
      });

      try {
        const result = await streamFromBackend(
          messageContent,
          updatedHistory,
          settingsRef.current,
          user.uid,
          controller.signal,
          // onToken — queue the text; the typewriter reveals it
          (token) => typewriter.push(token),
          // onStatus — the backend is doing something. We only need to know
          // *that* it is working: the stage text itself is never displayed.
          () => setIsPipelineActive(true),
          attachments,
          // The video can arrive before the text does. Show the failure card
          // only when the backend actually reported a failed search — not
          // merely because the message looked like a "play …" request.
          playback => {
            setVideoPlayback(playback);
            setVideoFailed(!playback.ok && Boolean(playback.query || askedToPlay));
          },
          // Memory block: injected when memory is enabled and entries exist
          settingsRef.current.memoryEnabled !== false ? buildMemoryPayload(memoriesRef.current) : undefined,
        );

        // Stream finished — show whatever is still queued before finalizing.
        typewriter.finish();
        const accumulatedText = typewriter.text;

        const clockSync = await clockRequest;
        setIsPipelineActive(false);
        setIsGeneratingImage(false);

        if (result.error) {
          // The route already writes a full sentence for the user; do not
          // stack a second apology on top of it.
          const alreadyReadable = /^[A-Z].*[.!?]$/.test(result.error) && result.error.length > 24;
          updateMessage(chat.id, placeholderId, {
            content: alreadyReadable
              ? result.error
              : `Sorry, SOHAM couldn't answer that just now. (${result.error})`,
            // Keep whatever sources did arrive: the partial answer may already
            // be on screen, and its citations are still true.
            sources: result.sources?.length ? result.sources : undefined,
            news: result.news?.items.length ? result.news : undefined,
            failed: true,
            errorCode: result.errorCode,
          });
          finalizeMessage(chat.id, placeholderId);
          return;
        }

        const clockPatch = clockSync
          ? {clockSync: {offsetMs: clockSync.offsetMs, syncedAt: startedAt, source: clockSync.source}}
          : {};

        /*
         * The video the backend played — or the failed search, so the failure
         * card is still there after a reload. A failure is only worth storing
         * when there is something to retry: an empty query would render a card
         * reading "Couldn't find a video for" and a Retry that searches for
         * nothing.
         *
         * When the request was vague and memory resolved it, `resolvedPlay`
         * holds the subject the reply is about. The backend searched the
         * literal phrase ("my favourite song"), so whatever it returned is not
         * the song being described. Re-search with the resolved subject and
         * use that instead.
         *
         * This is a second round trip, so it only happens when it is certain to
         * be the right call: the reference was vague, memory supplied a
         * concrete subject, and that subject differs from what was searched.
         * A resolved-but-identical query, or a search that already failed, is
         * left alone.
         */
        let finalVideo = result.video ?? videoPlayback;
        if (resolvedPlay && resolvedPlay !== (finalVideo?.query ?? askedToPlay)) {
          const corrected = await searchVideo(resolvedPlay);
          // Swap the card only on a real hit. A failed correction leaves the
          // backend's result in place — wrong song is still recoverable by the
          // candidate strip, an empty card is not.
          if (corrected.ok) finalVideo = corrected;
        }

        const retryQuery = (finalVideo?.query || askedToPlay || '').trim();
        const videoPatch = askedToPlay
          ? {
              video: finalVideo?.ok ? toStoredVideo(finalVideo) : undefined,
              videoSearch:
                finalVideo?.ok || !retryQuery
                  ? undefined
                  : {query: retryQuery, failed: true},
            }
          : {};

        // Telemetry and citations for this turn. Only written when present so
        // an older backend (no `sources` / `agentTools`) leaves no empty keys
        // on the message.
        /*
         * An unverified sign-in is not a dead end any more, but it still has to
         * be *known*: this turn used only what is on the device, the reason is
         * worth keeping for the next person who reads the transcript, and the
         * token behind it is worth refreshing once before the next turn.
         */
        const identityDegraded = Boolean(result.degradedLayers?.includes('identity'));

        const metaPatch = {
          sources: result.sources?.length ? result.sources : undefined,
          news: result.news?.items.length ? result.news : undefined,
          agentTools: result.agentTools?.length ? result.agentTools : undefined,
          responseTime: result.responseTime,
          degradedLayers: result.degradedLayers?.length ? result.degradedLayers : undefined,
          identityIssue: identityDegraded ? result.identityIssue : undefined,
          identityCode: identityDegraded ? result.identityCode : undefined,
          routeReason: result.routeReason,
        };

        /*
         * Trust this turn's word for the rest of the session: a verified turn
         * re-arms the private routes, a degraded one stops them. Recovery must
         * not need a reload, and a broken verifier must not be asked again.
         */
        identityVerifiedThisSession = !identityDegraded;

        if (identityDegraded) {
          refreshIdentityAfterDegradedTurn(user);
          /*
           * One line, once, pointing at the endpoint that answers "why?".
           * Without it the only symptom is an assistant that forgets the
           * user — which reads like a model problem, not an identity one.
           */
          if (!identityDegradedLogged) {
            identityDegradedLogged = true;
            console.warn(
              '[Identity] this answer was served anonymously — the backend could not verify the sign-in' +
                (result.identityCode ? ` (${result.identityCode})` : '') +
                '. Check GET /api/soham/whoami for the reason.',
            );
          }
        }

        // Image generation result
        if (result.imageUrl) {
          const imageContent = result.imageText ?? '✨ Here\'s your image!';
          updateMessage(chat.id, placeholderId, {
            content: imageContent,
            modelUsed: result.modelUsed,
            autoRouted: result.autoRouted,
            imageUrl: result.imageUrl,
            imageProvider: result.imageProvider,
            widgetIntent: storedIntent,
            ...clockPatch,
            ...videoPatch,
            ...metaPatch,
          });
          finalizeMessage(chat.id, placeholderId);
          return;
        }

        // Finalize streamed text.
        //
        // A turn can complete with no prose at all: the provider returns
        // nothing, a tool swallows its output, or the `done` event is lost
        // while a `sources` event already arrived. Finalising that as a success
        // produced an empty bubble with action buttons and a citation under it,
        // which reads as the product being broken. Anything with nothing
        // visible becomes an honest failure with a Retry instead.
        const finalContent = cleanResponseHeaders(accumulatedText);
        const emptyPatch = emptyReplyPatch({
          role: 'assistant',
          content: finalContent,
          imageUrl: result.imageUrl,
          video: result.video ?? videoPlayback ?? undefined,
          videoSearch: undefined,
        });

        updateMessage(chat.id, placeholderId, {
          content: emptyPatch ? emptyPatch.content : finalContent,
          modelUsed: result.modelUsed,
          autoRouted: result.autoRouted,
          routeReason: result.routeReason,
          widgetIntent: emptyPatch ? undefined : storedIntent,
          ...clockPatch,
          ...(emptyPatch
            ? // No citations and no video for a reply that was never written.
              {sources: undefined, failed: true, video: undefined, videoSearch: undefined}
            : {...videoPatch, ...metaPatch}),
        });
        finalizeMessage(chat.id, placeholderId);
        if (emptyPatch) return;

        // Extract memories asynchronously — save to server AND local IDB
        /*
         * This goes to the backend through `sohamFetch`, not to the old
         * `/api/extract-memories` route, which forwarded no user token and is
         * gone. The request/response shapes live in `memory-extract-client.ts`
         * because they are the part that drifted: the call used to send
         * `assistantMessage` while the route read `assistantResponse`, and it
         * answered 400 on every reply, so extraction never ran.
         *
         * `userId` is still sent because `/memory/extract` takes it in the body,
         * and the backend checks it against the token — sending it is a claim,
         * the token is the proof.
         */
        /*
         * Without an account there is no owner for the server to scope memory to,
         * so extraction happens through the device route: the backend extracts
         * and returns, this browser keeps the result. Nothing is stored
         * server-side, and the memory never leaves this device.
         *
         * `memoryEnabled === false` means the user switched memory off; nothing
         * is extracted at all in that case.
         */
        /*
         * A signed-in user whose token could not be verified is the case that
         * used to fall between the two paths and learn nothing at all: the
         * account route needs a verified uid (it fails closed on `/memory`), and
         * the device route was gated on `!user.uid`, which is false for them.
         * The reply landed, memory stayed empty, and nothing said so.
         *
         * The device route is the right one while identity is degraded: it
         * stores nothing server-side, and it is the only copy this browser can
         * keep for a turn the server could not attribute.
         */
        const memoryOn = settingsRef.current.memoryEnabled !== false;
        /*
         * Which route this turn's facts take.
         *
         * The account route needs a verified uid: `/memory` fails closed, so for
         * an anonymous visitor, an unverifiable sign-in, or a session where the
         * server has already refused once, calling it only produces a 503 in the
         * console. Those cases keep the fact on the device instead — which is
         * also the only copy that can exist for a turn the server could not
         * attribute.
         */
        const useDeviceMemoryPath =
          !user?.uid || identityDegraded || !identityVerifiedThisSession;

        if (memoryOn && finalContent && useDeviceMemoryPath) {
          void (async () => {
            try {
              const stored = await keepTurnOnDevice({
                userMessage: messageContent,
                assistantResponse: finalContent,
                memories: memoriesRef.current,
              });
              if (stored > 0) {
                // The panel reads this on its next mount; nothing else needs to
                // know. Logged without content — memory is private.
                console.info(`[Memory] Kept ${stored} memories on this device`);
              }
            } catch {
              // A failed extraction must never cost the reply that already landed.
            }
          })();
        }

        if (user.uid && !identityDegraded && identityVerifiedThisSession && finalContent && memoryOn) {
          void (async () => {
            try {
              const {sohamFetch: memoryFetch} = await import('@/lib/soham-fetch');
              const {buildMemoryExtractPayload, readExtractedMemories} = await import(
                '@/lib/memory-extract-client'
              );
              /*
               * No outage retry here: a 503 means the verifier is misconfigured,
               * and retrying a write that cannot succeed only doubles the failed
               * requests. The catch below keeps the fact on the device instead,
               * so a broken identity degrades memory rather than ending it.
               */
              const response = await memoryFetch(
                '/memory/extract',
                {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  body: JSON.stringify(buildMemoryExtractPayload(messageContent, finalContent, user.uid)),
                },
                {retryIdentityOutage: false},
              );
              const data = await response.json();
              const extracted = readExtractedMemories(data);
              if (extracted.length === 0) return;
              const { idbPutMemory } = await import('@/lib/indexed-db');
              const now = new Date().toISOString();
              for (const mem of extracted) {
                await idbPutMemory({
                  id: crypto.randomUUID(),
                  userId: user.uid,
                  content: mem.content,
                  category: mem.category,
                  source: 'ai',
                  enabled: true,
                  createdAt: now,
                  updatedAt: now,
                });
              }
            } catch {
              /*
               * The server refused (503 identity outage, 401 stale token, 403
               * mismatch). Stop asking for the rest of the session and keep this
               * turn on the device, which is the same boundary the anonymous
               * path uses.
               */
              identityVerifiedThisSession = false;
              if (!identityDegradedLogged) {
                identityDegradedLogged = true;
                console.warn(
                  '[Memory] the server would not accept this session\'s memory write, ' +
                    'so it is being kept on this device instead.',
                );
              }
              try {
                await keepTurnOnDevice({
                  userMessage: messageContent,
                  assistantResponse: finalContent,
                  memories: memoriesRef.current,
                });
              } catch {
                // Nothing left to do: the reply already landed.
              }
            }
          })();
        }

        // Auto-speak if enabled
        if (settingsRef.current.enableSpeech && finalContent) {
          setIsSpeaking(true);

          const filteredText = VoiceFilter.filterForTTS(finalContent, {
            removeRepetition: true,
            normalizeText: true,
            addPauses: true,
            fixPronunciation: true,
          });

          if (filteredText.length >= 3) {
            const voiceMap: Record<string, string> = {
              'Algenib': 'en-US-AriaNeural',
              'Enceladus': 'en-US-GuyNeural',
              'Achernar': 'en-US-JennyNeural',
              'Heka': 'en-IN-NeerjaNeural',
            };
            const selectedVoice =
              voiceMap[settingsRef.current.voice] || settingsRef.current.voice || 'en-US-AriaNeural';

            hybridTTS.speak({
              text: filteredText,
              voice: selectedVoice,
              rate: 1.0,
              pitch: 1.0,
              volume: 1.0,
              onEnd: () => setIsSpeaking(false),
              onError: () => setIsSpeaking(false),
            });
          } else {
            setIsSpeaking(false);
          }
        }
      } catch (err) {
        typewriter.cancel();
        if ((err as Error)?.name === 'AbortError') {
          // User cancelled — show the text received so far and keep it
          updateMessage(chat.id, placeholderId, {content: typewriter.text});
          finalizeMessage(chat.id, placeholderId);
        } else {
          /*
           * Say what actually went wrong.
           *
           * A rejected identity (`401 INVALID_USER_TOKEN`) and a `403` used to
           * both land on "something went wrong", which is why three 401s in a
           * console looked like a mystery failure in the UI. `userMessageFor`
           * turns the backend's code into the sentence the person can act on —
           * "please sign in again", "that belongs to another account" — and
           * keeps raw JSON and stack frames out of the transcript.
           */
          const {userMessageFor} = await import('@/lib/soham-fetch');
          updateMessage(chat.id, placeholderId, {
            content: userMessageFor(err),
            failed: true,
            // Where a code exists it is kept: the sentence is for the person,
            // the code is for whoever reads the transcript later.
            errorCode:
              err && typeof err === 'object' && 'code' in err
                ? String((err as {code: unknown}).code)
                : 'REQUEST_FAILED',
          });
          finalizeMessage(chat.id, placeholderId);
        }
      } finally {
        setIsLoadingFromAI(false);
        setIsGeneratingImage(false);
        setIsPipelineActive(false);
        setBuildIntent(null);
        /*
         * Drop the live card only once the message owns a copy.
         *
         * `videoPatch` writes the playback onto the message before this runs,
         * so the stored card can take over in the same commit. Clearing while
         * the message has nothing stored would unmount the player and mount a
         * fresh one a moment later — a restart by another name.
         *
         * If the message did not store a video (the search failed, or the turn
         * ended before it returned) the live card is the only one there is, so
         * it stays and keeps its retry button.
         */
        setVideoPlayback(null);
        setVideoQuery('');
        setVideoFailed(false);
      }
    },
    // The clock object is a fresh value every second; reading it through
    // clockRef keeps this callback stable while still seeing the latest sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isLoading, user, messages, addMessage, updateMessage, finalizeMessage, chat.id]
  );

  const handleStopGenerating = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsLoadingFromAI(false);
    setIsGeneratingImage(false);
    setIsPipelineActive(false);
    setBuildIntent(null);
  }, []);

  const stopSpeaking = useCallback(() => {
    hybridTTS.cancel();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setIsSpeaking(false);
  }, []);

  const handleRegenerateMessage = useCallback(
    async (messageId: string) => {
      if (isLoading || !user) return;

      const messageIndex = messages.findIndex(m => m.id === messageId);
      if (messageIndex === -1 || messageIndex === 0) return;

      const userMessage = messages[messageIndex - 1];
      if (!userMessage || userMessage.role !== 'user') return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      // Registered so an account change aborts this stream, not just a
      // later send from this screen.
      const untrack = trackRequest(controller);
      controller.signal.addEventListener('abort', untrack, {once: true});

      setIsLoadingFromAI(true);
      setIsPipelineActive(false);

      // Reset the existing assistant message to empty and stream into it
      updateMessage(chat.id, messageId, {content: '', modelUsed: undefined, autoRouted: undefined});

      const typewriter = createTypewriter(text => {
        updateMessage(chat.id, messageId, {content: text});
      });

      try {
        const result = await streamFromBackend(
          userMessage.content,
          messages.slice(0, messageIndex).map(m => ({role: m.role, content: m.content})),
          settingsRef.current,
          user.uid,
          controller.signal,
          token => typewriter.push(token),
          // Only whether work is happening matters now, not which stage it is.
          () => setIsPipelineActive(true),
          undefined,
          undefined,
          settingsRef.current.memoryEnabled !== false ? buildMemoryPayload(memoriesRef.current) : undefined,
        );

        typewriter.finish();
        const accumulatedText = typewriter.text;
        setIsPipelineActive(false);

        const regenerated = result.error
          ? `Sorry, I couldn't regenerate the response. ${result.error}`
          : cleanResponseHeaders(accumulatedText);

        // Same guard as the send path: a regeneration that produces nothing is
        // a failure, not an empty answer.
        const emptyPatch = result.error
          ? undefined
          : emptyReplyPatch({
              role: 'assistant',
              content: regenerated,
              imageUrl: result.imageUrl,
              video: result.video ?? undefined,
              videoSearch: undefined,
            });

        updateMessage(chat.id, messageId, {
          content: emptyPatch ? emptyPatch.content : regenerated,
          modelUsed: result.modelUsed,
          autoRouted: result.autoRouted,
          imageUrl: result.imageUrl,
          imageProvider: result.imageProvider,
          ...(emptyPatch ? {failed: true, sources: undefined} : {failed: undefined}),
        });
        finalizeMessage(chat.id, messageId);
      } catch (err) {
        typewriter.cancel();
        if ((err as Error)?.name !== 'AbortError') {
          const {userMessageFor} = await import('@/lib/soham-fetch');
          updateMessage(chat.id, messageId, {content: userMessageFor(err)});
          finalizeMessage(chat.id, messageId);
        }
      } finally {
        setIsLoadingFromAI(false);
        setIsPipelineActive(false);
      }
    },
    [isLoading, user, messages, chat.id, updateMessage, finalizeMessage]
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  // Greeting from SOHAM's IST clock (synced once the chat screen opens).
  const greeting = greetingForHour(istTime.hour);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[radial-gradient(circle_at_top,rgba(59,130,246,0.06),transparent_28%)]">

      {/* ── Messages, or the welcome screen when the chat is empty ── */}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {messages.length === 0 ? (
          /*
           * The empty state is deliberately one short column: a greeting, one
           * line saying what SOHAM does, and one row of suggestions. It used to
           * stack a large heading, capability chips, a labelled seven-tab panel
           * and a footer nav, which together ran past a phone screen and pushed
           * the message box — the reason the screen exists — below the fold.
           *
           * No brand mark here: the app chrome already carries the logo in the
           * sidebar.
           *
           * No footer nav either: About, Docs, Privacy and Contact all live in
           * Settings and on the landing page, and repeating them under the
           * composer of a brand-new chat gave the first screen the look of a
           * page footer.
           */
          <div className="flex min-h-full flex-col items-center justify-center px-4 py-8 animate-in fade-in slide-in-from-bottom-3 duration-500">
            <div className="mb-7 w-full max-w-xl text-center sm:mb-8">
              {/*
                * The greeting is the first thing read on a new chat, so it gets
                * the display face and the largest type on the screen — larger
                * than the old 28/32px, which sat barely above the body copy and
                * read as a section label rather than a welcome.
                *
                * Tracking tightens as the size grows: letterforms are designed
                * to sit at text sizes, and the gaps that look correct at 15px
                * look loose at 40px. The `greeting-heading` class balances the
                * two lines so a long first name does not leave one orphan word
                * on its own — see globals.css for why it is not `text-balance`.
                */}
              <h1 className="greeting-heading font-display text-[2rem] font-bold leading-[1.1] tracking-[-0.03em] sm:text-[2.5rem] md:text-[2.75rem]">
                {greeting},{' '}
                <span className="text-primary">{user?.displayName?.split(' ')[0] || 'there'}</span>
              </h1>
              <p className="greeting-sub mx-auto mt-3 max-w-md text-[13px] leading-relaxed text-muted-foreground sm:text-sm">
                What should we work on? I can search the web, read pages, play videos and draw
                charts — and answer from your own documents.
              </p>
            </div>

            <div className="w-full max-w-xl">
              <StarterPrompts onSendMessage={handleSendMessage} onEditPrompt={handleEditPrompt} />
            </div>
          </div>
        ) : (
          <ChatMessages
            messages={messages}
            isLoading={isLoadingFromAI}
            className="h-full"
            onRegenerateMessage={handleRegenerateMessage}
            onVideoSearched={handleVideoSearched}
            /*
             * The video for the reply being written. It renders inside the
             * streaming message, which is where it will live once the reply is
             * stored — so the player is created once and never moved. Passing
             * it down instead of mounting a second card in the dock is the fix
             * for the video restarting when the search finished.
             */
            liveVideo={
              videoPlayback
                ? {
                    playback: videoPlayback,
                    state: videoPlayback.ok ? 'ready' : 'failed',
                    query: videoPlayback.query || videoQuery,
                  }
                : videoQuery
                  ? {playback: null, state: videoFailed ? 'failed' : 'loading', query: videoQuery}
                  : null
            }
            liveVideoGesture={sentFromGesture}
            liveVideoRetrying={videoRetrying}
            onVideoRetry={retryVideo}
            settings={settings}
          />
        )}
      </div>

      {/* ── Input bar — docked to the bottom, over a fading gradient ──
          No hard top border: the gradient does the separation, so the last
          line of the answer dissolves into the dock instead of being cut. */}
      {/* Safe-area inset: on a notched phone the dock must clear the home
          indicator, and the extra bottom padding is what stops iOS Safari's
          collapsing toolbar from clipping the composer. */}
      <div className="composer-dock relative shrink-0 px-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] pt-3 md:px-4 md:pb-3">

        {/* Neutral "working" line — never the stage names from the server */}
        {!isSpeaking && isPipelineActive && <StreamStatus visible className="mb-2" />}

        {/*
         * The video player used to be mounted HERE, in the composer dock, so it
         * could start before the answer finished. It is not any more.
         *
         * Two mounts meant two iframes: this one played, then the reply
         * finalised and the card moved into the message, which unmounted this
         * copy and created a second one from `message.video`. A new iframe
         * starts at 0:00, so the video the user was watching restarted by
         * itself at the exact moment it "loaded and moved into the chat".
         *
         * The card now has one home — the message — and shows its searching
         * state there (see the `liveVideo` prop on ChatMessages). Same visual
         * result, one player, no handoff to lose.
         */}

        {/* Image generation indicator */}
        {isGeneratingImage && !isSpeaking && !isPipelineActive && (
          <div className="mb-2 flex items-center justify-center">
            <div className="flex items-center gap-2 rounded-full bg-primary/10 px-4 py-1.5 text-xs font-medium text-primary">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
              Generating image…
            </div>
          </div>
        )}

        {/* Speaking indicator */}
        {isSpeaking && (
          <div className="mb-2 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <div className="flex items-center gap-2 rounded-full bg-primary/10 px-4 py-2">
              <div className="h-2 w-2 animate-pulse rounded-full bg-primary" />
              <span>Speaking…</span>
              <button
                onClick={stopSpeaking}
                className="ml-2 rounded-full bg-destructive/10 px-3 py-1 text-xs font-medium text-destructive transition-colors hover:bg-destructive/20"
              >
                Stop
              </button>
            </div>
          </div>
        )}

        {/* Same measure as the messages, so the composer sits exactly under
            the bubbles rather than at a width of its own. */}
        <div className="chat-measure">
          <ChatInput
            onSendMessage={handleSendMessage}
            onStop={handleStopGenerating}
            isLoading={isLoading}
            userId={user?.uid}
            draft={draft}
          />
          {/*
            * The attribution line is welcome-screen furniture, not chat chrome.
            *
            * It printed under the composer on every screen, and once a
            * conversation is under way it is just a caption taking 16px of
            * vertical space — on a phone that is real estate measured against
            * the two lines of answer the user could have read instead. It now
            * shows only before the first message, where the empty screen has
            * room for it, and disappears when the conversation starts.
            *
            * The "building…" indicator stays visible regardless: that is live
            * status, not branding.
            */}
          {(messages.length === 0 || buildIntent?.build) && (
            <p className="flex items-center justify-center gap-1.5 px-1 pt-1.5 text-center text-[10px] text-muted-foreground">
              {messages.length === 0 && <span>SOHAM by CODEEX-AI</span>}
              {buildIntent?.build && (
                <>
                  {messages.length === 0 && <span aria-hidden="true">·</span>}
                  <span className="text-primary">building…</span>
                </>
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
