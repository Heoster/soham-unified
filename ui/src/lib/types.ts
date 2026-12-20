/** What kind of chat widget a message was asked to show (see chat-widgets.ts). */
export type MessageWidgetIntent = {
  /** IST clock (time/date question). */
  clock?: boolean;
  /** Countdown in seconds (timer request). */
  timerSeconds?: number;
  /** Code request, with the language asked for. */
  codeLanguage?: string | null;
  /** Build a whole HTML page — the reply gets a live preview. */
  html?: boolean;
  /** Picture request. */
  image?: boolean;
  /** Chart request. */
  chart?: boolean;
  /** File download request. */
  download?: boolean;
  /** Video request — the reply plays it. */
  video?: boolean;
};

/** A picture the user attached to their message (stored with it). */
export type MessageAttachment = {
  id: string;
  name: string;
  /** MIME type, e.g. image/png. */
  type: string;
  /** Compressed image data URL — survives a reload with the chat. */
  dataUrl: string;
  sizeBytes?: number;
};

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  modelUsed?: string;
  modelCategory?: 'general' | 'coding' | 'math' | 'conversation' | 'multimodal';
  autoRouted?: boolean;
  imageUrl?: string;
  imageProvider?: string;
  /** Widgets the user asked this reply for, so they survive a reload. */
  widgetIntent?: MessageWidgetIntent;
  /** Pictures attached to the message (user messages). */
  attachments?: MessageAttachment[];
  /** SOHAM server-clock sync captured when the reply landed. */
  clockSync?: {offsetMs: number; syncedAt: number; source: 'server' | 'device'};
  /** A video the reply plays — the picked one and its backups. */
  video?: MessageVideo;
  /** The video search failed; `query` holds what was asked for. */
  videoSearch?: {query: string; failed: boolean};
  /**
   * Research sources behind the answer, from the `sources` SSE event.
   *
   * Already deduped by URL, http(s)-only and capped at 12 by the backend, and
   * persisted with the message so an old chat still shows its citations.
   * `play_video` entries are dropped on arrival — the play card covers those.
   */
  sources?: MessageSource[];
  /**
   * Headline cards behind a news answer, from the `news` SSE event.
   *
   * Separate from `sources` on purpose: citations are links, headlines carry a
   * publisher and a publication time, and only some turns have them. Re-checked
   * on the way in and on the way out of IndexedDB (see lib/chat-news.ts).
   */
  news?: MessageNews;
  /** Tools the agent ran this turn (from `done.agentTools`). */
  agentTools?: string[];
  /** Latency for the turn, verbatim from `done.responseTime` (e.g. "8123ms"). */
  responseTime?: string;
  /**
   * Data layers that failed on this turn (`done.degradedLayers`). Presence
   * means the answer may lean on model knowledge instead of live data.
   */
  degradedLayers?: string[];
  /**
   * Why the sign-in could not be checked (`done.identityIssue`): 'unavailable'
   * is a provider problem to retry, 'invalid' is a token to replace. Stored
   * because `degradedLayers: ['identity']` alone cannot tell the two apart, and
   * a transcript without it cannot be diagnosed after the fact.
   */
  identityIssue?: 'invalid' | 'unavailable';
  /**
   * The precise cause behind `identityIssue` (`PROJECT_MISMATCH`,
   * `TOKEN_EXPIRED`, `BAD_SIGNATURE`, `KEY_SET_UNAVAILABLE`, …).
   *
   * Kept because "your sign-in couldn't be verified" is not something an
   * operator can act on, and a transcript that only says that is what made a
   * five-day outage look like a model forgetting a name.
   */
  identityCode?: string;
  /**
   * Why this model answered (`done.routeReason`): the one that was requested,
   * the router's choice, or a fallback after an earlier model errored.
   */
  routeReason?: 'requested' | 'auto' | 'fallback';
  /** Machine code behind a failed reply (e.g. `STREAM_FAILED`, `HTTP_500`). */
  errorCode?: string;
  /**
   * This reply failed. Rendered as an inline error bubble with a Retry that
   * re-sends the user turn, rather than a toast that vanishes before it can be
   * read. Kept on the message so the affordance survives the stream ending.
   */
  failed?: boolean;
};

/** One citation on a reply. Mirrors the backend's `sources[]` entry. */
/** One headline card: what was published, by whom, and when. */
export type MessageNewsItem = {
  title: string;
  url: string;
  /** Publication hostname without `www.`, e.g. `thehindu.com`. */
  publisher?: string;
  /** Publication time in epoch ms. Absent when the provider gave none. */
  publishedAt?: number;
};

/** The `news` payload of one turn (see server `core/news-digest.ts`). */
export type MessageNews = {
  query?: string;
  /** ISO timestamp of when the digest was assembled. */
  fetchedAt?: string;
  items: MessageNewsItem[];
};

export type MessageSource = {
  title: string;
  url: string;
  /** Which tool produced it: web_search, wikipedia, news_search, … */
  tool?: string;
};

/**
 * Stored form of a video playback (see lib/chat-video.ts). The objects are
 * VideoCandidate shapes; they are typed loosely here so `types.ts` does not
 * depend on the UI library.
 */
export type MessageVideo = {
  query: string;
  ok: boolean;
  video: unknown;
  candidates: unknown[];
  index: number;
  message?: string;
  at: number;
};

export type Chat = {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

// Model IDs offered in the model picker. Keep in sync with models-config.json,
// which mirrors the backend's routing/models-config.json.
export type ModelId =
  // Google Gemini
  | 'gemini-3.6-flash'
  | 'gemini-3.5-flash-lite'
  | 'gemini-3.1-flash-lite'
  // OpenRouter free router
  | 'openrouter-free-router'
  // Groq (only answers when Groq is enabled on the backend)
  | 'groq-gpt-oss-120b'
  | 'groq-gpt-oss-20b'
  | 'groq-qwen3.8-27b';

// Alias for backward compatibility
export type Model = ModelId;

export type Voice = 'troy' | 'diana' | 'hannah' | 'autumn' | 'austin' | 'daniel';

// Model category type
export type ModelCategory = 'general' | 'coding' | 'math' | 'conversation' | 'multimodal';

export type Settings = {
  model: 'auto' | ModelId;
  preferredCategory?: ModelCategory;
  tone: 'helpful' | 'formal' | 'casual';
  technicalLevel: 'beginner' | 'intermediate' | 'expert';
  responseFontWeight?: 'regular' | 'medium' | 'bold';
  enableSpeech: boolean;
  voice: Voice;
  /** Inject the USER_MEMORY block into every outgoing message. Default: true. */
  memoryEnabled?: boolean;
};

// User profile for personality feature
export type UserProfile = {
  userId: string;
  communicationStyle?: 'direct' | 'detailed' | 'casual' | 'technical';
  preferences?: {
    responseLength?: 'concise' | 'balanced' | 'detailed';
    codeExamples?: boolean;
    explanationStyle?: 'simple' | 'moderate' | 'advanced';
  };
  memories?: UserMemory[];
  createdAt: string;
  updatedAt: string;
};

export type UserMemory = {
  id: string;
  content: string;
  category: 'preference' | 'fact' | 'context' | 'skill';
  timestamp: string;
  relevance: number; // 0-1 score for memory importance
};

// Types for Genkit flows
export interface ProcessUserMessageInput {
  message: string;
  // Use a simpler history type that only includes what the AI needs.
  // This prevents schema validation errors from extra fields like id or createdAt.
  history: Array<{
    role: 'user' | 'assistant';
    content: string;
  }>;
  settings: Settings;
  userId?: string; // Optional user ID for memory system integration
}

export interface TextToSpeechInput {
  text: string;
  voice: Voice;
}

export interface TextToSpeechOutput {
  audio: string;
}

export interface SolveImageEquationInput {
  photoDataUri: string;
}

export interface SolveImageEquationOutput {
  recognizedEquation: string;
  solutionSteps: string;
  isSolvable: boolean;
  modelUsed?: string;
}

export interface AnalyzePdfInput {
  pdfDataUri: string;
  question: string;
}

export interface AnalyzePdfOutput {
  answer: string;
}
