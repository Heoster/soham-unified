'use client';

import {memo, useCallback, useMemo, useState, useEffect, useRef} from 'react';
import {User, Copy, Check, RefreshCw, Volume2, VolumeX, Download, ZoomIn, X, Maximize2} from 'lucide-react';
import {cn} from '@/lib/utils';
import {Avatar, AvatarFallback, AvatarImage} from '@/components/ui/avatar';
import {type Message, type Settings} from '@/lib/types';
import {useAuth} from '@/hooks/use-auth';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {formatDistanceToNow} from 'date-fns';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import {normalizeMath, remarkLooseBold, restoreHashComments, sanitizeAIContent} from '@/lib/chat-markdown';
import {chatSanitizeSchema} from '@/lib/markdown-sanitize';
import {rehypeMath, remarkMathPlugin} from '@/lib/markdown-math';
import {mathComponents} from '@/components/math-markdown';
import {SourcesList} from './widgets/sources-list';
import {MessageMeta} from './widgets/message-meta';
import {MessageShare} from './message-share';
import {Button} from '@/components/ui/button';
import {Prism as SyntaxHighlighter} from 'react-syntax-highlighter';
import {oneDark} from 'react-syntax-highlighter/dist/cjs/styles/prism';
import {hybridTTS} from '@/lib/hybrid-tts';
import {VoiceFilter} from '@/lib/voice-filter';
import {SohamLogo} from '@/components/soham-logo';
import {
  buildDownloadBlob,
  defaultFilename,
  extractCodeFiles,
  fromStoredIntent,
  inferWidgetsFromReply,
  pickPrimaryFile,
  triggerBrowserDownload,
  widgetsForStoredMessage,
  type ChatWidget,
  type WidgetIntent,
} from '@/lib/chat-widgets';
import {MessageWidgets} from './widgets/message-widgets';
import {VideoCard} from './widgets/video-card';
import {searchVideo as searchVideoFor} from '@/lib/video-search';
import {fromStoredVideo, readVideoPayload, toStoredVideo, type VideoPlayback} from '@/lib/chat-video';

interface ChatMessageProps {
  message: Message;
  settings: Settings;
  onRegenerate?: () => void;
  /** The reply is still streaming in. */
  isStreaming?: boolean;
  /** A video search was retried from this message — store the new result. */
  onVideoSearched?: (messageId: string, playback: VideoPlayback) => void;
  /**
   * The video for the reply being written, owned by the panel.
   *
   * Rendered in place of the stored card while the reply streams, so the player
   * has exactly one mount point. See chat-panel.tsx for the bug this solves.
   */
  liveVideo?: LiveVideo | null;
  liveVideoGesture?: boolean;
  liveVideoRetrying?: boolean;
  onVideoRetry?: (query: string) => void;
}

/**
 * The live card's state, as the message renderer needs it.
 *
 * Defined once, here, and imported by chat-messages.tsx: it is the contract
 * between the panel (which owns the search) and the message (which owns the
 * player), so two copies could drift apart.
 */
export interface LiveVideo {
  playback: VideoPlayback | null;
  state: 'loading' | 'ready' | 'failed';
  query: string;
}

// ─── Sanitize image URLs to allow only http/https/blob/data:image URIs ──────
function sanitizeImageUrl(url: string): string | null {
  if (url.startsWith('data:image/')) return url;
  try {
    const { protocol } = new URL(url);
    if (protocol === 'https:' || protocol === 'http:' || protocol === 'blob:') return url;
  } catch {
    // invalid URL
  }
  return null;
}

function hasEmbeddedImage(content: string): boolean {
  return /!\[[^\]]*\]\(([^)]+)\)|<img\b[^>]*src=/i.test(content);
}

// ─── Inline image card with mobile-optimised lightbox + download ─────────────
function GeneratedImage({
  src: rawSrc,
  alt,
  provider,
}: {
  src: string;
  alt?: string;
  /** Which engine drew it — shown as a badge on the card (B.8). */
  provider?: string;
}) {
  const src = sanitizeImageUrl(rawSrc);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [imgError, setImgError] = useState(false);

  const handleDownload = async (e: React.MouseEvent) => {
    if (!src) return;
    e.stopPropagation();
    setDownloading(true);
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const ext = blob.type.split('/')[1] || 'png';
      a.download = `soham-image-${Date.now()}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      window.open(src, '_blank', 'noopener,noreferrer');
    } finally {
      setDownloading(false);
    }
  };

  // Keyboard close
  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLightboxOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxOpen]);

  // Lock body scroll when lightbox open
  useEffect(() => {
    document.body.style.overflow = lightboxOpen ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [lightboxOpen]);

  if (!src) {
    return (
      <div className="my-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
        Image blocked: invalid or unsafe URL.
      </div>
    );
  }

  if (imgError) {
    return (
      <div className="my-3 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
        Failed to load image.{' '}
        <a href={src} target="_blank" rel="noopener noreferrer" className="underline">Open directly</a>
      </div>
    );
  }

  return (
    <>
      {/* ── Card ── */}
      <div className="not-prose group my-4 w-full max-w-full overflow-hidden rounded-xl border border-border/60 bg-muted/30 shadow-sm">
        <div
          className="relative cursor-zoom-in overflow-hidden"
          role="button"
          tabIndex={0}
          aria-label="Open image preview"
          onClick={() => setLightboxOpen(true)}
          onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && setLightboxOpen(true)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={alt || 'Generated image'}
            className="w-full max-h-[480px] object-contain transition-transform duration-300 group-hover:scale-[1.02]"
            loading="lazy"
            onError={() => setImgError(true)}
          />
          {provider && (
            // 10px mono on a dark wash: legible over any artwork, and it
            // never competes with the picture.
            <span className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-white/90 backdrop-blur-sm">
              {provider}
            </span>
          )}
          <div className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors group-hover:bg-black/20 group-active:bg-black/30">
            <div className="flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100">
              <Maximize2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Click to preview</span>
              <span className="sm:hidden">Tap to preview</span>
            </div>
          </div>
        </div>

        {/* Action bar */}
        <div className="flex flex-col gap-3 border-t border-border/40 bg-background/60 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:py-2">
          <div className="min-w-0 flex-1">
            {/* The raw data URI used to be dumped here. Absolute URLs are an
                anti-pattern (B.14) and a base64 blob is pure noise, so the
                card just names itself now. */}
            <div className="text-xs text-muted-foreground">
              {provider ? `${provider} image` : 'Generated image'}
            </div>
            {alt && alt !== 'Generated image from SOHAM' && (
              <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground/80">{alt}</p>
            )}
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
            <Button asChild variant="ghost" size="sm" className="h-10 w-full justify-center gap-1.5 px-2 text-xs touch-manipulation sm:h-9 sm:min-w-[2.5rem] sm:w-auto">
              <a href={src} target="_blank" rel="noopener noreferrer">
                <span className="hidden sm:inline">View in browser</span>
                <span className="sm:hidden">View</span>
              </a>
            </Button>
            <Button
              variant="ghost" size="sm"
              className="h-10 w-full justify-center gap-1.5 px-2 text-xs touch-manipulation sm:h-9 sm:min-w-[2.5rem] sm:w-auto"
              onClick={() => setLightboxOpen(true)}
            >
              <ZoomIn className="h-4 w-4" />
              <span className="hidden sm:inline">Preview</span>
              <span className="sm:hidden">Preview</span>
            </Button>
            <Button
              variant="ghost" size="sm"
              className="col-span-2 h-10 w-full justify-center gap-1.5 px-2 text-xs touch-manipulation sm:col-span-1 sm:h-9 sm:min-w-[2.5rem] sm:w-auto"
              onClick={handleDownload}
              disabled={downloading}
            >
              <Download className="h-4 w-4" />
              <span>{downloading ? 'Saving…' : 'Download'}</span>
            </Button>
          </div>
        </div>
      </div>

      {/* ── Lightbox ── */}
      {lightboxOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          className="fixed inset-0 z-50 flex flex-col bg-black/95 backdrop-blur-sm"
          onClick={() => setLightboxOpen(false)}
        >
          {/* Top bar */}
          <div
            className="flex shrink-0 items-center justify-between px-4 pt-safe pb-2 pt-3"
            onClick={e => e.stopPropagation()}
          >
            <span className="text-sm font-medium text-white/80">AI Generated Image</span>
            <button
              className="rounded-full bg-white/10 p-2.5 text-white transition-colors hover:bg-white/20 active:bg-white/30 touch-manipulation"
              onClick={() => setLightboxOpen(false)}
              aria-label="Close preview"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Image area — pinch-zoom works natively on mobile */}
          <div
            className="flex flex-1 items-center justify-center overflow-hidden px-3 py-2"
            onClick={() => setLightboxOpen(false)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={alt || 'Generated image'}
              className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
              style={{ touchAction: 'pinch-zoom' }}
              onClick={e => e.stopPropagation()}
            />
          </div>

          {/* Bottom bar — safe area aware for notched phones */}
          <div
            className="shrink-0 flex items-center justify-between gap-3 border-t border-white/10 bg-black/70 px-4 py-3 pb-safe backdrop-blur-sm"
            onClick={e => e.stopPropagation()}
          >
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs text-white/50 underline underline-offset-2 touch-manipulation"
            >
              Open in browser
            </a>
            <Button
              size="default"
              variant="secondary"
              className="h-11 gap-2 px-6 text-sm touch-manipulation"
              onClick={handleDownload}
              disabled={downloading}
            >
              <Download className="h-4 w-4" />
              {downloading ? 'Saving…' : 'Download'}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * "5 minutes ago", kept current. Messages are memoised (see ChatMessage), so
 * this refreshes itself instead of waiting for the message to render again.
 */
function RelativeTime({date}: {date: string}) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatDistanceToNow(new Date(date), {addSuffix: true})}</>;
}

function ChatMessageView({
  message,
  settings,
  onRegenerate,
  isStreaming = false,
  onVideoSearched,
  liveVideo = null,
  liveVideoGesture = false,
  liveVideoRetrying = false,
  onVideoRetry,
}: ChatMessageProps) {
  const {user} = useAuth();
  const [isMounted, setIsMounted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedCode, setCopiedCode] = useState<{[key: string]: boolean}>({});
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const isSpeakingRef = useRef(false);
  /**
   * A retry of a video that was already stored on this message.
   *
   * The failure card's Retry used to be dead on any message read back from
   * history: the button needs a query, the panel owns the search, and nothing
   * connected the two. Searching here and reporting the result up through
   * `onVideoSearched` keeps the panel as the single writer of message state.
   */
  const [storedVideoRetrying, setStoredVideoRetrying] = useState(false);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  // Update ref directly alongside state to avoid stale closure issues
  const setIsSpeakingSync = (val: boolean) => {
    isSpeakingRef.current = val;
    setIsSpeaking(val);
  };

  useEffect(() => {
    return () => {
      if (isSpeakingRef.current) {
        hybridTTS.cancel();
      }
    };
  }, []);

  const isAssistant = message.role === 'assistant';
  const shouldRenderAttachedImage = isAssistant && !!message.imageUrl && !hasEmbeddedImage(message.content);
  const responseFontWeight = settings.responseFontWeight ?? 'regular';
  const assistantTypographyClass =
    responseFontWeight === 'bold'
      ? 'font-semibold prose-p:font-semibold prose-li:font-semibold prose-strong:font-bold'
      : responseFontWeight === 'regular'
        ? 'font-normal prose-p:font-normal prose-li:font-normal prose-strong:font-semibold'
        : 'font-medium prose-p:font-medium prose-li:font-medium prose-strong:font-bold';

  // ── Chat widgets ────────────────────────────────────────────────────────
  // A reply asked for the time, a timer, code or a picture carries the widget
  // for it. While streaming, code is read from the live text so the preview
  // fills in with the answer; afterwards the saved intent keeps it.
  const liveFiles = useMemo(
    () => (isAssistant ? extractCodeFiles(message.content) : []),
    [isAssistant, message.content]
  );
  const livePrimary = useMemo(() => pickPrimaryFile(liveFiles), [liveFiles]);

  const messageWidgets = useMemo<ChatWidget[]>(() => {
    if (!isAssistant) return [];
    const intent: WidgetIntent = fromStoredIntent(message.widgetIntent ?? null);

    // Saved replies still get widgets even when the intent was not stored
    // (chats written before this feature), read from the reply itself.
    if (!message.widgetIntent && !isStreaming) {
      return widgetsForStoredMessage(message.content, message.imageUrl, message.news);
    }

    // During streaming, a code request shows its widget as soon as the first
    // fence opens.
    const streamIntent: typeof intent = isStreaming
      ? {...intent, codeLanguage: intent.codeLanguage ?? (livePrimary ? livePrimary.language : null), chart: intent.chart}
      : intent;

    return inferWidgetsFromReply({
      content: message.content,
      intent: streamIntent,
      clock: message.clockSync
        ? {source: message.clockSync.source, offsetMs: message.clockSync.offsetMs, syncedAt: message.clockSync.syncedAt, timezoneLabel: 'IST'}
        : null,
      imageUrl: message.imageUrl,
      news: message.news,
    });
  }, [isAssistant, isStreaming, message.widgetIntent, message.clockSync, message.imageUrl, message.news, message.content, livePrimary]);

  /**
   * The video card for this message, rebuilt from what was stored with it.
   *
   * Two different things can be stored, and they must NOT look the same:
   *
   *   • a video was found — with candidates, render the player
   *   • only a failure was recorded — render the failure card
   *
   * The second case used to fire whenever there was no `message.video`, even
   * though the reply had clearly found the video and named its year and
   * channel. Opening such a chat then showed \"Couldn't find a video\" under a
   * correct answer. So the failure card is only used when the search really
   * did fail, and the retry target is the query the user typed — kept in
   * `videoSearch.query` — never an empty string.
   */
  const videoCard = useMemo<{
    playback: VideoPlayback | null;
    state: 'ready' | 'failed';
    query: string;
  } | null>(() => {
    if (!isAssistant) return null;

    const stored = fromStoredVideo(message.video);
    if (stored) {
      // A real hit wins over any stale failure marker.
      if (stored.ok && stored.candidates.length > 0) {
        return {playback: stored, state: 'ready', query: stored.query};
      }
      // A recorded failure with a readable reason, but no playable candidate.
      return {
        playback: stored,
        state: 'failed',
        query: message.videoSearch?.query || stored.query,
      };
    }

    if (message.videoSearch) {
      return {playback: null, state: 'failed', query: message.videoSearch.query};
    }

    return null;
  }, [isAssistant, message.video, message.videoSearch]);

  /**
   * Retry the search for a video stored on this message.
   *
   * The result goes up through `onVideoSearched` rather than being kept local:
   * the panel is the only thing that writes message state, and a second writer
   * would race with a reply that is still streaming.
   */
  const retryStoredVideo = useCallback(async () => {
    const query = (message.videoSearch?.query || videoCard?.query || '').trim();
    if (!query || storedVideoRetrying) return;
    if (!onVideoSearched) return;
    setStoredVideoRetrying(true);
    try {
      const playback = await searchVideoFor(query);
      onVideoSearched(message.id, playback);
    } finally {
      setStoredVideoRetrying(false);
    }
  }, [message.id, message.videoSearch?.query, videoCard?.query, storedVideoRetrying, onVideoSearched]);

  const liveCode = useMemo(() => {
    if (!isAssistant || !livePrimary) return null;
    return {
      file: livePrimary,
      extraFiles: liveFiles.filter(file => file !== livePrimary),
      isStreaming,
      isBuilding: Boolean(message.widgetIntent?.codeLanguage || message.widgetIntent?.html) || liveFiles.length > 1,
    };
  }, [isAssistant, livePrimary, liveFiles, isStreaming, message.widgetIntent]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCodeCopy = async (code: string, index: string) => {
    await navigator.clipboard.writeText(code);
    setCopiedCode(prev => ({...prev, [index]: true}));
    setTimeout(() => setCopiedCode(prev => ({...prev, [index]: false})), 2000);
  };

  /** Saves a code block as a file with the right extension for its language. */
  const handleCodeDownload = (code: string, language?: string) => {
    const normalized = language ?? '';
    const file = {
      filename: defaultFilename(normalized || 'text'),
      language: normalized || 'text',
      code,
      start: 0,
      end: 0,
      open: false,
    };
    triggerBrowserDownload(buildDownloadBlob(file, [file]), file.filename);
  };

  const handleRegenerate = async () => {
    if (onRegenerate) {
      setIsRegenerating(true);
      try {
        onRegenerate();
      } finally {
        setIsRegenerating(false);
      }
    }
  };

  const handleSpeak = async () => {
    if (isSpeaking) {
      hybridTTS.cancel();
      setIsSpeakingSync(false);
      return;
    }

    try {
      const filteredText = VoiceFilter.filterForTTS(message.content, {
        removeRepetition: true,
        normalizeText: true,
        addPauses: true,
        fixPronunciation: true,
      });

      // If filtered text is too short, try speaking the raw content stripped of markdown
      const textToSpeak = filteredText.length >= 3
        ? filteredText
        : message.content.replace(/```[\s\S]*?```/g, '').replace(/[#*_`~]/g, '').trim();

      if (textToSpeak.length < 3) {
        return;
      }

      setIsSpeakingSync(true);
      await hybridTTS.speak({
        text: textToSpeak,
        voice: 'troy',
        rate: 1.0,
        pitch: 1.0,
        volume: 1.0,
        onEnd: () => {
          setIsSpeakingSync(false);
        },
        onError: () => {
          setIsSpeakingSync(false);
        },
      });
    } catch (error) {
      console.error('TTS error:', error);
      hybridTTS.cancel();
      setIsSpeakingSync(false);
    }
  };

  if (!isMounted) {
    return null;
  }
  
  const renderMarkdownCode = ({inline, className, children, ...props}: any) => {
    const match = /language-(\w+)/.exec(className || '');
    const language = match?.[1]?.toLowerCase();
    const codeString = restoreHashComments(String(children).replace(/\n$/, ''), language);
    const codeIndex = `${message.id}-${codeString.substring(0, 20)}`;

    // The widget already shows this file — with its preview, copy and download
    // — so do not print the same code twice in one reply. Every file the widget
    // took is checked, not only the main one.
    const shownByWidget = (() => {
      if (inline) return false;
      const raw = String(children).trim();
      return messageWidgets.some(widget => {
        if (widget.type !== 'code') return false;
        if (widget.code.trim() === raw) return true;
        return (widget.extraFiles ?? []).some(file => file.code.trim() === raw);
      });
    })();
    if (shownByWidget) return null;

    if (!inline && language === 'mermaid') {
      return (
        <div className="my-4 overflow-hidden rounded-xl border border-border/70 bg-background/70">
          <div className="border-b border-border/70 bg-muted/50 px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            Diagram
          </div>
          <pre className="overflow-x-auto p-4 text-sm leading-6 text-foreground">
            <code {...props}>{codeString}</code>
          </pre>
        </div>
      );
    }
    
    return !inline && match ? (
      <div className="relative group my-4 overflow-hidden rounded-[14px] border border-border/70 bg-[#0B0C10]">
        {/* Code header: the three dots read as a window chrome, the language
            label sits in mono next to them. Copy/Save stay on the right. */}
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] bg-white/[0.03] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden shrink-0 items-center gap-[5px] sm:flex" aria-hidden="true">
              <span className="h-2.5 w-2.5 rounded-full bg-[#FF5F57]/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#FEBC2E]/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-[#28C840]/80" />
            </span>
            <span className="truncate font-mono text-[11px] font-medium lowercase tracking-wide text-white/45">
              {match[1]}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-10 px-2.5 text-white/60 hover:bg-white/10 hover:text-white opacity-100 touch-manipulation transition-opacity sm:h-7 sm:px-2 md:opacity-0 md:group-hover:opacity-100"
              onClick={() => handleCodeCopy(codeString, codeIndex)}
            >
              {copiedCode[codeIndex] ? (
                <>
                  <Check className="h-3 w-3 mr-1 text-green-500" />
                  <span className="text-xs">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 mr-1" />
                  <span className="text-xs">Copy</span>
                </>
              )}
            </Button>
            {/* Every code block downloads as a file, not just the main widget */}
            <Button
              variant="ghost"
              size="sm"
              className="h-10 px-2.5 text-white/60 hover:bg-white/10 hover:text-white opacity-100 touch-manipulation transition-opacity sm:h-7 sm:px-2 md:opacity-0 md:group-hover:opacity-100"
              onClick={() => handleCodeDownload(codeString, language)}
              title="Download code as a file"
            >
              <Download className="h-3 w-3 mr-1" />
              <span className="text-xs">Save</span>
            </Button>
          </div>
        </div>
        <SyntaxHighlighter
          style={oneDark}
          language={match[1]}
          PreTag="div"
          className="soham-code-block !mt-0 !rounded-none !border-0"
          customStyle={{
            margin: 0,
            background: 'transparent',
            maxWidth: '100%',
            overflowX: 'auto',
          }}
          {...props}
        >
          {codeString}
        </SyntaxHighlighter>
      </div>
    ) : (
      <code
        className={cn(
          // Inline code per B.4: accent-soft wash, 6px radius, slightly
          // smaller than body so it does not disturb the line rhythm.
          'break-words rounded-[6px] bg-accent-soft px-1.5 py-0.5 text-[0.85em] font-medium text-foreground',
          className
        )}
        {...props}
      >
        {children}
      </code>
    );
  };

  return (
    <TooltipProvider delayDuration={100}>
      <div
        className={cn(
          'group flex w-full max-w-full items-start gap-3 overflow-hidden md:gap-4 animate-in fade-in-0 slide-in-from-bottom-4 duration-500',
          !isAssistant && 'flex-row-reverse'
        )}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Avatar
              className={cn(
                'h-8 w-8 md:h-10 md:w-10 shrink-0 ring-2 ring-offset-2 ring-offset-background transition-all',
                isAssistant ? 'bg-primary ring-primary/20' : 'bg-accent ring-accent/20'
              )}
            >
              {isAssistant ? (
                <>
                  <AvatarImage src="/soham-logo.svg" alt="SOHAM" />
                  <AvatarFallback className="bg-primary text-primary-foreground font-semibold">
                    <SohamLogo size={24} />
                  </AvatarFallback>
                </>
              ) : (
                <>
                  <AvatarImage
                    src={user?.photoURL ?? ''}
                    alt={user?.displayName ?? 'User'}
                  />
                  <AvatarFallback className="bg-accent text-accent-foreground font-semibold">
                    {user?.displayName ? (
                      user.displayName.charAt(0).toUpperCase()
                    ) : (
                      <User size={20} />
                    )}
                  </AvatarFallback>
                </>
              )}
            </Avatar>
          </TooltipTrigger>
          <TooltipContent side={isAssistant ? 'right' : 'left'}>
            <p>{isAssistant ? 'SOHAM' : user?.displayName ?? 'You'}</p>
          </TooltipContent>
        </Tooltip>

        {/*
          * The bubble fills the column.
          *
          * It used to be capped at 86%, then 78% on large screens — and that
          * cap applied on TOP of a 760px container, so an answer got 78% of
          * 760px = 593px inside a 1440px window. Nearly 40% of the chat area
          * was empty margin, which is the "empty space on the AI response side"
          * this fixes. Long prose is already bounded by the measure itself, so
          * the extra cap bought nothing but dead space.
          *
          * `min-w-0` stays: a wide table or a long URL inside a reply must be
          * able to shrink rather than force the column wider.
          */}
        <div className={cn('flex min-w-0 w-full flex-col gap-2', !isAssistant && 'items-end')}>
          <div
            className={cn(
              'relative w-full max-w-full overflow-hidden rounded-2xl px-3 py-3 shadow-sm transition-all hover:shadow-md md:px-4',
              isAssistant
                ? message.failed
                  // A failed reply is still a message, not a toast: it keeps
                  // its place, gets a danger edge, and offers Retry below.
                  ? 'bg-muted text-foreground rounded-tl-sm border-l-[3px] border-destructive/70'
                  : 'bg-muted text-foreground rounded-tl-sm'
                : 'bg-primary text-primary-foreground rounded-tr-sm'
            )}
          >
            <div className={cn(
              'prose prose-sm min-w-0 max-w-full break-words text-[0.97rem] leading-8 [overflow-wrap:anywhere] md:text-[1rem]',
              isStreaming && 'streaming-caret',
              // Base prose resets
              'prose-pre:my-4 prose-pre:p-0 prose-pre:bg-transparent',
              'prose-code:text-sm prose-code:bg-transparent prose-code:px-0 prose-code:py-0 prose-code:rounded-none',
              'prose-headings:mt-6 prose-headings:mb-3 prose-headings:scroll-mt-20 prose-headings:font-semibold',
              // Tuned down from prose's defaults: a chat reply is not a doc.
              'prose-h1:text-[1.15em] prose-h2:text-[1.08em] prose-h3:text-[1.02em]',
              'prose-ul:my-4 prose-ol:my-4',
              'prose-li:my-2 prose-li:leading-8',
              'prose-hr:my-6',
              // Assistant bubble — dark/light adaptive
              isAssistant && [
                'dark:prose-invert',
                assistantTypographyClass,
                'prose-p:my-3.5 prose-p:leading-8 prose-p:text-foreground/95',
                'prose-strong:font-bold prose-strong:text-foreground',
                'prose-a:text-primary prose-a:no-underline hover:prose-a:underline',
                'prose-blockquote:border-primary/60 prose-blockquote:bg-primary/5 prose-blockquote:text-foreground/90',
                'prose-hr:border-border/70',
              ],
              // User bubble — always light text on primary bg
              !isAssistant && [
                'prose-invert',
                // prose-invert's body colour is gray-300, which is hard to read on the
                // blue bubble; use the primary foreground instead.
                '[--tw-prose-invert-body:hsl(var(--primary-foreground))]',
                'prose-p:my-2.5 prose-p:leading-7',
                'prose-a:text-white/90 prose-a:underline',
                'prose-strong:text-white',
                'prose-code:text-white/90',
                'prose-blockquote:border-white/40 prose-blockquote:text-white/80',
                'prose-hr:border-white/20',
              ],
            )}>
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMathPlugin, [remarkLooseBold, {streaming: isStreaming}], remarkBreaks]}
                rehypePlugins={[rehypeRaw, [rehypeSanitize, chatSanitizeSchema], rehypeMath]}
                components={{
                  ...mathComponents,
                  a: ({node, ...props}) => (
                    <a
                      {...props}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(
                        'break-all underline underline-offset-2 transition-colors',
                        isAssistant
                          ? 'text-primary decoration-primary/40 hover:decoration-primary'
                          : 'text-white/90 decoration-white/40 hover:decoration-white'
                      )}
                    />
                  ),
                  img: ({node: _node, src, alt}) => (
                    <GeneratedImage src={src || ''} alt={alt} />
                  ),
                  code: ({node, inline, className, children, ...props}: any) =>
                    renderMarkdownCode({inline, className, children, ...props}),
                  table: ({node, ...props}) => (
                    <div className="not-prose my-5 max-w-full overflow-x-auto rounded-xl border border-border/60 shadow-sm">
                      <table className="w-full border-collapse text-sm" {...props} />
                    </div>
                  ),
                  thead: ({node, ...props}) => (
                    <thead className="bg-primary/10 border-b-2 border-primary/20" {...props} />
                  ),
                  tbody: ({node, ...props}) => (
                    <tbody className="divide-y divide-border/50" {...props} />
                  ),
                  tr: ({node, ...props}) => (
                    <tr className="transition-colors even:bg-muted/30 hover:bg-primary/5" {...props} />
                  ),
                  th: ({node, ...props}) => (
                    <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-widest text-primary/80 border-r border-primary/10 last:border-r-0 whitespace-nowrap" {...props} />
                  ),
                  td: ({node, ...props}) => (
                    <td className="px-4 py-3 align-top leading-6 text-foreground/90 border-r border-border/30 last:border-r-0" {...props} />
                  ),
                  ul: ({node, ...props}) => <ul className="my-4 list-disc space-y-1.5 pl-6" {...props} />,
                  ol: ({node, ...props}) => <ol className="my-4 list-decimal space-y-1.5 pl-6" {...props} />,
                  li: ({node, ...props}) => (
                    <li
                      className={cn('pl-1 leading-7', isAssistant ? 'marker:text-primary' : 'marker:text-white/70')}
                      {...props}
                    />
                  ),
                  strong: ({node, ...props}) => (
                    <strong className={cn('font-bold', isAssistant ? 'text-foreground' : 'text-white')} {...props} />
                  ),
                  em: ({node, ...props}) => (
                    <em className={cn('italic', isAssistant ? 'text-foreground/90' : 'text-white/90')} {...props} />
                  ),
                  del: ({node, ...props}) => (
                    <del className="line-through opacity-70" {...props} />
                  ),
                  u: ({node, ...props}: any) => (
                    <u className="underline underline-offset-2 not-italic" {...props} />
                  ),
                  mark: ({node, ...props}: any) => (
                    <mark className="bg-yellow-200/80 dark:bg-yellow-500/30 text-foreground rounded px-0.5" {...props} />
                  ),
                  sup: ({node, ...props}: any) => <sup className="text-[0.75em] align-super" {...props} />,
                  sub: ({node, ...props}: any) => <sub className="text-[0.75em] align-sub" {...props} />,
                  small: ({node, ...props}: any) => <small className="text-[0.85em] opacity-70" {...props} />,
                  kbd: ({node, ...props}: any) => (
                    <kbd className={cn(
                      'rounded border px-1.5 py-0.5 text-[0.8em] font-mono shadow-sm',
                      isAssistant ? 'border-border bg-muted' : 'border-white/30 bg-white/10'
                    )} {...props} />
                  ),
                  p: ({node, ...props}) => (
                    <p
                      className={cn(
                        'my-3.5 leading-8',
                        isAssistant && responseFontWeight === 'bold' && 'font-semibold',
                        isAssistant && responseFontWeight === 'medium' && 'font-medium'
                      )}
                      {...props}
                    />
                  ),
                  br: () => <br className="block my-1" />,
                  hr: ({node, ...props}) => (
                    <hr className={cn('my-6 border-0 h-px', isAssistant ? 'bg-border/50' : 'bg-white/20')} {...props} />
                  ),
                  h1: ({node, ...props}) => (
                    <h1 className={cn(
                      'mt-8 mb-4 text-[1.6rem] font-bold tracking-tight leading-tight border-b-2 pb-2',
                      isAssistant ? 'border-primary/30' : 'border-white/25'
                    )} {...props} />
                  ),
                  h2: ({node, ...props}) => (
                    <h2 className={cn(
                      'mt-7 mb-3 text-[1.3rem] font-bold tracking-tight leading-snug',
                      'pl-3 border-l-4',
                      isAssistant ? 'border-primary/70' : 'border-white/50'
                    )} {...props} />
                  ),
                  h3: ({node, ...props}) => (
                    <h3 className={cn(
                      'mt-6 mb-2 text-[1.1rem] font-semibold leading-snug',
                      'pl-2.5 border-l-[3px]',
                      isAssistant ? 'border-primary/40' : 'border-white/35'
                    )} {...props} />
                  ),
                  h4: ({node, ...props}) => (
                    <h4 className="mt-5 mb-2 text-base font-semibold leading-snug" {...props} />
                  ),
                  h5: ({node, ...props}) => (
                    <h5 className="mt-4 mb-1 text-sm font-semibold uppercase tracking-widest opacity-75" {...props} />
                  ),
                  h6: ({node, ...props}) => (
                    <h6 className="mt-3 mb-1 text-xs font-semibold uppercase tracking-widest opacity-55" {...props} />
                  ),
                  blockquote: ({node, ...props}) => (
                    <blockquote className={cn(
                      'my-4 border-l-4 px-4 py-3 italic rounded-r-lg',
                      isAssistant ? 'border-primary/60 bg-primary/5 text-foreground/90' : 'border-white/40 bg-white/10 text-white/90'
                    )} {...props} />
                  ),
                }}
              >
                {normalizeMath(sanitizeAIContent(message.content), {streaming: isStreaming})}
              </ReactMarkdown>

              {shouldRenderAttachedImage && (
                <GeneratedImage
                  src={message.imageUrl || ''}
                  alt="Generated image from SOHAM"
                  provider={message.imageProvider}
                />
              )}

              {/*
                * A video the reply plays: right under the text, above the
                * generated image, so it reads as part of the answer.
                *
                * `liveVideo` wins while the reply streams. It carries the video
                * the moment the backend names one, so this is where the player
                * first appears — and where it stays after the reply is stored
                * and `message.video` takes over. One mount point, one iframe,
                * no restart.
                */}
              {(liveVideo || videoCard) && (
                <VideoCard
                  playback={liveVideo ? liveVideo.playback : videoCard!.playback}
                  state={liveVideo ? liveVideo.state : videoCard!.state}
                  query={liveVideo ? liveVideo.query : videoCard!.query}
                  userGesture={liveVideo ? liveVideoGesture : true}
                  retrying={liveVideo ? liveVideoRetrying : storedVideoRetrying}
                  onRetry={
                    liveVideo
                      ? onVideoRetry
                        ? () => onVideoRetry(liveVideo.query)
                        : undefined
                      : () => void retryStoredVideo()
                  }
                />
              )}

              {messageWidgets.length > 0 && (
                <MessageWidgets
                  widgets={messageWidgets.filter(
                    widget => widget.type !== 'image' || widget.kind !== 'url' || !shouldRenderAttachedImage
                  )}
                  liveCode={liveCode}
                />
              )}
              {/* Citations sit under the answer, inside the message body,
                  so they read as part of it rather than as chrome. */}
              <SourcesList sources={message.sources} />
            </div>

            {isAssistant && message.failed && onRegenerate && (
              <div className="mt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={handleRegenerate}
                  disabled={isRegenerating}
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', isRegenerating && 'animate-spin')} aria-hidden="true" />
                  {isRegenerating ? 'Retrying…' : 'Retry'}
                </Button>
              </div>
            )}

            {isAssistant && (
              <div className="mt-2">
                <MessageMeta
                  modelUsed={message.modelUsed}
                  responseTime={message.responseTime}
                  agentTools={message.agentTools}
                  degradedLayers={message.degradedLayers}
                  identityCode={message.identityCode}
                  routeReason={message.routeReason}
                />
              </div>
            )}
          </div>

          <div className={cn(
            'flex flex-wrap items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity duration-150',
            !isAssistant && 'flex-row-reverse'
          )}>
            {message.createdAt && (
              <span className="text-[11px] text-muted-foreground px-1.5 select-none">
                <RelativeTime date={message.createdAt} />
              </span>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="h-9 w-9 touch-manipulation sm:h-7 sm:w-7" onClick={handleCopy}>
                  {copied
                    ? <Check className="h-3.5 w-3.5 text-green-500" />
                    : <Copy className="h-3.5 w-3.5" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent><p>{copied ? 'Copied!' : 'Copy'}</p></TooltipContent>
            </Tooltip>

            {isAssistant && (
              <>
                {/* No Speak on a reply with nothing to say. A failed turn may
                    still carry text (a real error sentence), so this tests the
                    body rather than the flag. */}
                {(message.content.trim() || isSpeaking) && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-9 w-9 touch-manipulation sm:h-7 sm:w-7" onClick={handleSpeak}>
                        {isSpeaking
                          ? <VolumeX className="h-3.5 w-3.5 text-primary animate-pulse" />
                          : <Volume2 className="h-3.5 w-3.5" />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent><p>{isSpeaking ? 'Stop' : 'Speak'}</p></TooltipContent>
                  </Tooltip>
                )}

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost" size="icon" className="h-9 w-9 touch-manipulation sm:h-7 sm:w-7"
                      onClick={handleRegenerate}
                      disabled={isRegenerating || !onRegenerate}
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', isRegenerating && 'animate-spin')} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent><p>{isRegenerating ? 'Regenerating…' : 'Regenerate'}</p></TooltipContent>
                </Tooltip>

                <MessageShare message={message} className="h-9 w-9 touch-manipulation sm:h-7 sm:w-7" />
              </>
            )}
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

/**
 * Memoised: while a reply streams in, only the message that changes renders
 * again, instead of every earlier reply being parsed and drawn on each token.
 * Messages are replaced, not mutated, when they change (use-chat-history.ts).
 */
export const ChatMessage = memo(ChatMessageView);
