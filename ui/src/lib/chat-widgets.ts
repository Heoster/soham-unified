/**
 * Chat widgets — what SOHAM shows inside a reply.
 *
 * A chat answer is text, but some answers are better used than read: the time
 * that keeps ticking, a countdown you can start, code you can run or download,
 * a chart of the numbers in the reply, a picture you asked for.
 *
 * This file is the single place that decides which of those a message gets.
 * It is plain TypeScript (no React, no DOM) so the same rules can be unit
 * tested and reused by the chat panel and the message renderer.
 *
 *   detectWidgetIntent(message)   — what the user asked for, before sending
 *   inferWidgetsFromReply(...)    — special widgets found in the finished reply
 *
 * Two of them are not asked for at all, they are read from the turn:
 *   • news    — headline cards, from the backend's structured `news` payload
 *   • events  — an agenda of the dates the reply itself states
 *   extractCodeFiles(markdown)    — code blocks, with a filename guess
 *   buildPreviewHtml(files)       — one runnable HTML document (for <iframe srcDoc>)
 *   buildDownloadBlob(file, all)  — the file a Download button hands over
 */

import {SOHAM_TIME_ZONE_LABEL} from './soham-time';
import {eventsFromReply, type ReplyEvent} from './chat-events';
import type {MessageNews, MessageNewsItem} from './types';

// ── Widget types ─────────────────────────────────────────────────────────────

export type ChatWidgetType = 'clock' | 'timer' | 'code' | 'chart' | 'image' | 'news' | 'events';

/** IST clock widget: shows SOHAM's server clock, synced when the reply lands. */
export interface ClockWidget {
  type: 'clock';
  id: string;
  source: 'server' | 'device';
  /** Server clock minus device clock, in milliseconds (0 when unsynced). */
  offsetMs: number;
  /** Local device time at which the offset was measured. */
  syncedAt: number;
  timezoneLabel: string;
}

/** A countdown the user can start, pause and reset. */
export interface TimerWidget {
  type: 'timer';
  id: string;
  seconds: number;
  label: string;
}

/** Code the reply contains, with its own preview, copy and download. */
export interface CodeWidget {
  type: 'code';
  id: string;
  language: string;
  filename: string;
  code: string;
  /** Code blocks that arrived after this one (small snippets are merged here). */
  extraFiles?: {filename: string; language: string; code: string}[];
}

/** A chart drawn from a table in the reply. */
export interface ChartWidget {
  type: 'chart';
  id: string;
  kind: 'bar' | 'line';
  title: string;
  labels: string[];
  values: number[];
  unit?: string;
}

/** A picture: an SVG the reply drew, or an image URL the user asked for. */
export interface ImageWidget {
  type: 'image';
  id: string;
  kind: 'svg' | 'url';
  title: string;
  svg?: string;
  src?: string;
}

/**
 * Headline cards for a news answer. The data comes from the backend's `news`
 * payload (`server/core/news-digest.ts`), not from parsing the reply: a
 * headline card without a real publication time would be decoration.
 */
export interface NewsWidget {
  type: 'news';
  id: string;
  /** The query the headlines were found for, when the backend sent one. */
  query?: string;
  /** When the digest was assembled (ISO). */
  fetchedAt?: string;
  items: MessageNewsItem[];
}

/**
 * An agenda of the dated rows a reply states — "what's on this week", an exam
 * schedule, a fixture list. Read from the reply by `eventsFromReply`, never
 * invented: a row appears only because the answer named its date.
 */
export interface EventsWidget {
  type: 'events';
  id: string;
  items: ReplyEvent[];
}

export type ChatWidget =
  | ClockWidget
  | TimerWidget
  | CodeWidget
  | ChartWidget
  | ImageWidget
  | NewsWidget
  | EventsWidget;

// ── What the user asked for ──────────────────────────────────────────────────

export interface WidgetIntent {
  /** Asking for the time or the date — the reply gets an IST clock. */
  clock: boolean;
  /** Asking for a countdown — the reply gets a start-able timer. */
  timerSeconds: number | null;
  /** The raw timer length, kept separately so it can be stored on a message. */
  timerRequested?: boolean;
  /** Asking for code in a specific language (null = not a code request). */
  codeLanguage: string | null;
  /** Asks to build a whole HTML/CSS/JS page — gets a live preview. */
  html: boolean;
  /** Asks for a picture — the image widget is primed while streaming. */
  image: boolean;
  /** Asks for a chart or graph — a table in the reply becomes a chart. */
  chart: boolean;
  /** Asks for a file to download. */
  download: boolean;
  /** Everything the user wants generated, for the "compiling" status line. */
  build: boolean;
  /** Asks SOHAM to play a video — the card plays it above/inside the reply. */
  video: boolean;
}

const NO_INTENT: WidgetIntent = {
  clock: false,
  timerSeconds: null,
  codeLanguage: null,
  html: false,
  image: false,
  chart: false,
  download: false,
  build: false,
  video: false,
};

/** Places whose wall clock is IST; a time question about these gets the clock. */
const IST_PLACES = [
  'india', 'delhi', 'new delhi', 'mumbai', 'kolkata', 'chennai', 'bengaluru', 'bangalore',
  'hyderabad', 'pune', 'jaipur', 'lucknow', 'kanpur', 'meerut', 'khatauli', 'shamli',
  'agra', 'noida', 'gurugram', 'gurgaon', 'ahmedabad', 'surat', 'bhopal', 'patna', 'ranchi',
  'chandigarh', 'dehradun', 'srinagar', 'guwahati', 'bhubaneswar', 'kochi', 'goa', 'indore',
  'varanasi', 'prayagraj', 'mathura', 'moradabad', 'saharanpur', 'muzaffarnagar',
];

/** Words that make a message a build request rather than a time question. */
const BUILD_VERBS =
  /\b(create|make|build|generate|write|code|develop|design|scaffold|implement|html|css|javascript|js|react|component|page|file|app|website|script|function|program|class|snippet|codebase)\b/i;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim();
}

function hasAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some(pattern => pattern.test(text));
}

/** The place named after "time in …", if the message names one. */
function namedPlace(text: string): string | null {
  const match = text.match(/\b(?:time|date|day)\s+(?:is\s+it\s+)?in\s+([a-z][a-z .'-]{1,30}?)\s*[?.!]?$/i);
  return match ? match[1].trim().toLowerCase() : null;
}

/** True when the message is a question about the current time or date. */
export function detectClockQuestion(message: string): boolean {
  const text = normalize(message);
  if (!text || text.length > 220) return false;

  // "What is time complexity…", "in real time", "from time to time" are not
  // questions about the clock.
  if (
    hasAny(text, [
      /\btime\s+(complexity|series|limit|frame|stamp\s+of|zone\s+of|zones?\b)/,
      /\b(in|real|run)[- ]?time\b(?!\s*(now|is|please))/,
      /\bfrom\s+time\s+to\s+time\b/,
      /\btime\s+(management|table|planning|travel|passes)\b/,
      /\b(date\s+picker|timestamp|epoch|unix)\b/,
      /\bhow\s+(much|long)\s+time\b/,
      /\bwhat\s+time\s+(did|do|does|will)\b/,
    ])
  ) {
    return false;
  }

  // A request to build something (a clock, an HTML page) is a code request,
  // answered with a Code widget — not a clock widget.
  const place = namedPlace(text);
  if (place && !IST_PLACES.some(known => place.includes(known))) return false;

  const asksClock = hasAny(text, [
    /\bwhat(?:'s| is)\s+(?:the\s+)?time\b/,
    /\bwhat\s+time\s+is\s+it\b/,
    /\b(?:current|exact|local|server|soham)\s+time\b/,
    /\btime\s+(?:now|right\s+now|please|hai|hoga)\b/,
    /\btime\??$/,
    /\b(?:show|tell|give)\s+(?:me\s+)?(?:the\s+)?(?:current\s+)?time\b/,
    /\bwhat(?:'s| is)\s+(?:the\s+)?(?:date|day)\b/,
    /\b(?:show|tell|give)\s+me\s+(?:the\s+)?(?:current\s+)?(?:date|day)\b/,
    /\b(?:the\s+)?date\s+(?:today|now|right\s+now)\b/,
    /\b(?:show|display)\s+(?:me\s+)?(?:a\s+|the\s+)?clock\b/,
    /\bwhat\s+day\s+is\s+(?:it|today)\b/,
    /\b(?:today'?s?|current|aaj\s+ki)\s+date\b/,
    /\b(?:kitna|kitne)\s+baja\b/,
    /\bsamay\s+kya\b/,
    /\bwhat\s+is\s+(?:the\s+)?ist\s+time\b/,
  ]);

  if (!asksClock) return false;
  if (BUILD_VERBS.test(text) && !/\bwhat(?:'s| is)\s+the\s+time\b/.test(text)) return false;
  return true;
}

/** Seconds asked for in a countdown ("5 minute timer", "countdown from 90s"). */
export function detectTimerRequest(message: string): number | null {
  const text = normalize(message);
  if (!text || text.length > 220) return null;

  const isTimer = hasAny(text, [
    /\b(timer|countdown|count\s+down|stopwatch|pomodoro)\b/,
    /\b(down|back)\s+(counting|count)\b/,
  ]);
  if (!isTimer) return null;
  // "Why does my timer code fail?" is a coding question.
  if (BUILD_VERBS.test(text) && !/\b(set|start|begin|run|give|make|need)\b/.test(text)) return null;

  if (/\bpomodoro\b/.test(text)) return 25 * 60;

  const unitMap: Record<string, number> = {
    h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
    m: 60, min: 60, mins: 60, minute: 60, minutes: 60,
    s: 1, sec: 1, secs: 1, second: 1, seconds: 1,
  };

  const metric = text.match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/);
  if (metric) {
    const amount = Number.parseFloat(metric[1]);
    const seconds = Math.round(amount * (unitMap[metric[2]] ?? 60));
    if (seconds > 0) return Math.min(seconds, 12 * 3600);
  }

  const clockForm = text.match(/(\d{1,2}):(\d{2})/);
  if (clockForm) {
    const seconds = Number.parseInt(clockForm[1], 10) * 60 + Number.parseInt(clockForm[2], 10);
    if (seconds > 0) return Math.min(seconds, 12 * 3600);
  }

  // A bare "timer" gets the classic 5 minutes.
  return 5 * 60;
}

const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript', javascript: 'javascript', jsx: 'jsx', ts: 'typescript', typescript: 'typescript',
  tsx: 'tsx', py: 'python', python: 'python', html: 'html', html5: 'html', css: 'css', scss: 'scss',
  sass: 'sass', json: 'json', md: 'markdown', markdown: 'markdown', sh: 'bash', shell: 'bash',
  bash: 'bash', zsh: 'bash', powershell: 'powershell', ps1: 'powershell', sql: 'sql', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', 'c++': 'cpp', cs: 'csharp', csharp: 'csharp', go: 'go', golang: 'go',
  rs: 'rust', rust: 'rust', php: 'php', rb: 'ruby', ruby: 'ruby', kt: 'kotlin', kotlin: 'kotlin',
  swift: 'swift', yaml: 'yaml', yml: 'yaml', xml: 'xml', svg: 'svg', vue: 'vue', svelte: 'svelte',
  dart: 'dart', r: 'r', matlab: 'matlab', lua: 'lua', perl: 'perl', scala: 'scala', graphql: 'graphql',
};

/** Languages the user may name in a code request. */
export function normalizeLanguage(value: string | undefined | null): string | null {
  if (!value) return null;
  const key = value.trim().toLowerCase();
  return LANGUAGE_ALIASES[key] ?? (key.length > 0 ? key : null);
}

/** CSS, JS and text answers are code answers; a language is not required. */
export function detectCodeRequest(message: string): {language: string | null; html: boolean} | null {
  const text = normalize(message);
  const html = /\b(html|web\s?page|landing\s+page|webpage|website|single[- ]page|calculator\s+app|to-?do\s+app)\b/.test(text);

  if (html) return {language: 'html', html: true};

  const languageNames = Object.keys(LANGUAGE_ALIASES)
    .filter(key => key.length > 1)
    .map(key => key.replace(/\+/g, '\\+'))
    .sort((a, b) => b.length - a.length)
    .join('|');
  // 'c++' needs its plus signs escaped; every other alias is plain letters.
  const namesLanguage = hasAny(text, [
    new RegExp(`\\b(?:${languageNames})\\b`),
    /\b(?:programming|code|snippet|function|script|algorithm|component)\b/,
  ]);
  const asksToBuild = hasAny(text, [
    /\b(write|create|make|build|generate|code|develop|implement|show\s+me|give\s+me|need)\b/,
    /\bhow\s+(?:do|to)\s+(?:i|you)\b/,
  ]);
  const asksHowTo = /\bhow\s+to\s+(?:fix|debug|install|deploy|configure|use|run|import|export)\b/.test(text);
  const isConceptQuestion = /\b(what\s+is|what\s+are|explain|difference|why\s+(?:is|does)|meaning)\b/.test(text) && !/\b(write|create|make|build|code|example|snippet)\b/.test(text);

  if (!namesLanguage || !asksToBuild || isConceptQuestion) return null;

  const explicit = text.match(
    new RegExp(`\\b(?:in|using|with|for)\\s+(${languageNames})\\b`)
  ) ?? text.match(new RegExp(`\\b(${languageNames})\\b`));
  const language = normalizeLanguage(explicit?.[1]) ?? null;

  // "Write a function that …" with no language named still gets the code widget.
  if (!explicit && !asksHowTo) return {language: null, html};
  if (asksHowTo && !/\b(code|example|snippet)\b/.test(text)) return null;
  return {language, html};
}

/** Phrases that name a chart, table or diagram — 'draw a chart' is not a picture. */
const NOT_AN_IMAGE = /\b(chart|graph|plot|table|diagram|flowchart|flow\s?chart|mind\s?map|timeline|schematic|map|wireframe|sitemap)\b/i;

/** True when the user wants a picture generated. */
export function detectImageRequest(message: string): boolean {
  if (NOT_AN_IMAGE.test(message)) return false;
  return (
    /\b(generate|create|make|draw|paint|design|produce|sketch|illustrate|render|visualize|depict)\b.*(image|picture|photo|illustration|artwork|painting|drawing|sketch|wallpaper|poster|logo|banner|thumbnail|avatar|portrait|landscape|scene)/i.test(message) ||
    /\b(draw|paint|sketch|illustrate|render|visualize)\s+(me|a|an|the|this)\b/i.test(message) ||
    /\b(image|picture|photo|illustration|pic|painting|sketch|drawing|artwork)\s+(of|showing|depicting|with|featuring)\b/i.test(message) ||
    /\b(show|give|send)\s+me\s+(an?|the)?\s*(image|picture|photo|illustration|drawing|painting|sketch)\b/i.test(message) ||
    /\b(i\s+)?(want|need|would like)\s+(an?|the|me\s+an?)?\s*(image|picture|photo|illustration|drawing|painting|sketch|artwork)\b/i.test(message) ||
    /\b(photo-?realistic|photorealistic|anime|manga|cartoon|3d render|watercolor|oil painting|digital art|pixel art|concept art)\b/i.test(message) ||
    /\b(tasveer|chitra)\s+(bana|banao|dikhao|chahiye)\b/i.test(message) ||
    /\bgenerate\s+image\b/i.test(message)
  );
}

/** True when the user asked for a chart, graph or plot. */
export function detectChartRequest(message: string): boolean {
  const text = normalize(message);
  return hasAny(text, [
    /\b(chart|graph|plot|visuali[sz]e|dashboard|trend)\b/,
    /\b(bar|line|pie|area|scatter)\s+(chart|graph|plot)\b/,
  ]);
}

/** True when the user asked for a file to save. */
export function detectDownloadRequest(message: string): boolean {
  const text = normalize(message);
  return hasAny(text, [
    /\b(download|save\s+(?:it\s+)?as\s+(?:a\s+)?(?:file|txt|text|md|markdown|html|csv|json|pdf|docx?))\b/,
    /\b(as|into|to)\s+(?:a\s+)?(?:text|txt|md|markdown|csv|json|html|pdf|docx?|word)\s+(?:file|download)\b/,
    /\b(file|attachment)\s+(?:download|dedo|chahiye)\b/,
    /\bexport\s+(?:this|it|the)\b/,
    /\bdownload\s+(?:this|it|that|the)\b/,
  ]);
}

/** Everything the message asks SOHAM for, decided once, before sending. */
export function detectWidgetIntent(message: string): WidgetIntent {
  if (!message || !message.trim()) return NO_INTENT;

  const timerSeconds = detectTimerRequest(message);
  const codeRequest = detectCodeRequest(message);
  const clock = timerSeconds === null && !codeRequest && detectClockQuestion(message);
  const image = !codeRequest && detectImageRequest(message);
  const chart = detectChartRequest(message);
  const download = detectDownloadRequest(message);

  // "play <something>" — the video card. Kept in sync with
  // playQueryFromMessage() in chat-video.ts, which the panel uses to show the
  // searching card before the backend has answered.
  const video = !codeRequest && playRequested(message);

  const intent: WidgetIntent = {
    clock,
    timerSeconds,
    timerRequested: timerSeconds !== null,
    codeLanguage: codeRequest?.language ?? null,
    html: Boolean(codeRequest?.html),
    image,
    chart,
    download,
    video,
    build: Boolean(codeRequest || (image && !clock)),
  };

  if (
    !intent.clock &&
    !intent.build &&
    !intent.chart &&
    !intent.download &&
    !intent.video &&
    intent.timerSeconds === null
  ) {
    return NO_INTENT;
  }
  return intent;
}

/** True for "play …, put on …, /play …" but not "play chess with me". */
function playRequested(message: string): boolean {
  const match = message.trim().match(/^(?:\/play\s+|(?:please\s+)?(?:play|put on|stream)\s+)(.+)$/i);
  const query = match?.[1]?.trim();
  if (!query || query.length < 2) return false;
  return !/^(chess|a game|with me)\b/i.test(query);
}

// ── Code blocks in a reply ───────────────────────────────────────────────────

export interface CodeFile {
  /** Filename shown on the widget, e.g. `index.html`. */
  filename: string;
  /** Normalized language, e.g. `html`; empty when the fence had no tag. */
  language: string;
  code: string;
  /** Offsets of the whole fenced block in the reply. */
  start: number;
  end: number;
  /** True when the fence is still open (reply is mid-stream). */
  open: boolean;
}

const EXTENSIONS: Record<string, string> = {
  html: 'html', css: 'css', scss: 'scss', sass: 'sass', javascript: 'js', jsx: 'jsx',
  typescript: 'ts', tsx: 'tsx', python: 'py', json: 'json', markdown: 'md', bash: 'sh',
  shell: 'sh', powershell: 'ps1', sql: 'sql', java: 'java', c: 'c', cpp: 'cpp', csharp: 'cs',
  go: 'go', rust: 'rs', php: 'php', ruby: 'rb', kotlin: 'kt', swift: 'swift', yaml: 'yml',
  xml: 'xml', svg: 'svg', vue: 'vue', svelte: 'svelte', dart: 'dart', r: 'r', lua: 'lua',
  graphql: 'graphql', text: 'txt', plaintext: 'txt', txt: 'txt', csv: 'csv', diff: 'diff',
  dockerfile: 'dockerfile', nginx: 'conf', toml: 'toml', ini: 'ini', makefile: 'mk',
};

export function languageToExtension(language: string): string {
  return EXTENSIONS[language] ?? 'txt';
}

/** Default filenames per language, so a download has a sensible name. */
const DEFAULT_NAMES: Record<string, string> = {
  html: 'index.html', css: 'styles.css', scss: 'styles.scss', javascript: 'script.js',
  jsx: 'App.jsx', typescript: 'index.ts', tsx: 'App.tsx', python: 'main.py', json: 'data.json',
  markdown: 'notes.md', bash: 'script.sh', shell: 'script.sh', powershell: 'script.ps1',
  sql: 'query.sql', java: 'Main.java', c: 'main.c', cpp: 'main.cpp', csharp: 'Program.cs',
  go: 'main.go', rust: 'main.rs', php: 'index.php', ruby: 'main.rb', kotlin: 'Main.kt',
  swift: 'main.swift', yaml: 'config.yml', xml: 'document.xml', svg: 'drawing.svg',
  vue: 'App.vue', svelte: 'App.svelte', dart: 'main.dart', r: 'script.r', lua: 'main.lua',
  graphql: 'query.graphql', text: 'notes.txt', plaintext: 'notes.txt', csv: 'data.csv',
};

export function defaultFilename(language: string): string {
  return DEFAULT_NAMES[language] ?? `snippet.${languageToExtension(language)}`;
}

/** Keeps a model-suggested filename safe to hand to the file system. */
export function sanitizeFilename(name: string, fallback: string): string {
  const cleaned = name
    .split(/[\\/]/)
    .pop()
    ?.replace(/[<>:"|?*\u0000-\u001f]/g, '')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned || cleaned.length === 0) return fallback;
  return cleaned.slice(0, 80);
}

const FILENAME_HINT = /(?:`|\/\/|#|<!--|;|\*)\s*([\w./-]+\.(?:html?|css|scss|jsx?|tsx?|py|json|md|sh|ps1|sql|java|c|h|cpp|cs|go|rs|php|rb|kt|swift|ya?ml|xml|svg|vue|svelte|dart|lua|txt|csv))`?/i;

function filenameFromFence(info: string, language: string, index: number, taken: Set<string>): string {
  const normalized = normalizeLanguage(info.split(/[\s{]/)[0]) ?? '';
  const hint = info.match(FILENAME_HINT)?.[1];
  let candidate = hint ? sanitizeFilename(hint, '') : '';

  if (!candidate) {
    const base = defaultFilename(language || normalized);
    if (!taken.has(base)) return base;
    const dot = base.lastIndexOf('.');
    candidate = `${base.slice(0, dot)}-${index + 1}${base.slice(dot)}`;
  }

  // A second `index.html` in the same reply gets a suffix, never a duplicate.
  if (taken.has(candidate)) {
    const dot = candidate.lastIndexOf('.');
    candidate = dot > 0
      ? `${candidate.slice(0, dot)}-${index + 1}${candidate.slice(dot)}`
      : `${candidate}-${index + 1}`;
  }
  return candidate;
}

/**
 * Every fenced code block in `markdown`, in order, with a filename. An
 * unclosed final fence (mid-stream) is returned with `open: true`.
 */
export function extractCodeFiles(markdown: string): CodeFile[] {
  if (!markdown || !markdown.includes('```')) return [];

  const files: CodeFile[] = [];
  const taken = new Set<string>();
  const fence = /(`{3,}|~{3,})([^\n]*)\n/g;
  let match: RegExpExecArray | null;

  while ((match = fence.exec(markdown)) !== null) {
    const marker = match[1];
    const info = (match[2] ?? '').trim();
    const bodyStart = match.index + match[0].length;
    const closing = new RegExp(`(?:^|\\n)[ \\t]*${marker[0] === '`' ? '`' : '~'}{${marker.length},}[ \\t]*(?:\\n|$)`);
    const rest = markdown.slice(bodyStart);
    const close = closing.exec(rest);
    const rawBody = close ? rest.slice(0, close.index) : rest;
    const code = rawBody.replace(/\n$/, '');
    const language = normalizeLanguage(info.split(/[\s{]/)[0]) ?? '';

    // Empty or purely decorative fences are not code.
    if (code.trim()) {
      const filename = filenameFromFence(info, language, files.length, taken);
      taken.add(filename);
      files.push({
        filename,
        language,
        code,
        start: match.index,
        end: close ? bodyStart + close.index + close[0].length : markdown.length,
        open: !close,
      });
    }

    if (!close) break;
    fence.lastIndex = bodyStart + close.index + close[0].length;
  }

  return files;
}

/** The reply's "main" file: the longest HTML/CSS/JS block, else the longest block. */
export function pickPrimaryFile(files: CodeFile[]): CodeFile | null {
  if (files.length === 0) return null;
  const web = files.filter(file => ['html', 'css', 'javascript', 'jsx', 'tsx'].includes(file.language));
  if (web.length > 0) {
    const html = web.find(file => file.language === 'html');
    if (html) return html;
    return web.reduce((best, file) => (file.code.length > best.code.length ? file : best));
  }
  return files.reduce((best, file) => (file.code.length > best.code.length ? file : best));
}

// ── Running the code (the "auto compile" part) ───────────────────────────────

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Wraps an HTML fragment in a full document when the model left out the
 * boilerplate, and inlines sibling CSS/JS files so a multi-file answer still
 * runs from one string.
 */
export function buildPreviewHtml(
  primary: CodeFile,
  allFiles: CodeFile[] = [],
  options: {theme?: 'light' | 'dark'} = {}
): string {
  const byName = new Map(allFiles.map(file => [file.filename, file]));
  const cssFiles = allFiles.filter(file => ['css', 'scss', 'sass'].includes(file.language));
  const jsFiles = allFiles.filter(file => ['javascript', 'jsx'].includes(file.language) && file !== primary);

  let html = primary.language === 'html' ? primary.code : '';
  const css = primary.language === 'css' ? primary.code : cssFiles.map(file => file.code).join('\n\n');
  const js = primary.language === 'javascript' ? primary.code : '';

  if (primary.language === 'javascript' && jsFiles.length > 0) {
    // A JS answer with several blocks: everything after the first is a helper.
    return buildPreviewHtml(
      {...primary, code: primary.code},
      allFiles.filter(file => file !== primary),
      options
    );
  }

  if (primary.language === 'html') {
    // Replace stylesheet/script references with the reply's own blocks.
    html = html.replace(
      /<link[^>]+href=["']([^"']+\.css)["'][^>]*>/gi,
      (tag, href: string) => {
        const file = byName.get(href.replace(/^\.\//, ''));
        return file ? `<style>\n${file.code}\n</style>` : tag;
      }
    );
    html = html.replace(
      /<script[^>]+src=["']([^"']+\.js)["'][^>]*>\s*<\/script>/gi,
      (tag, src: string) => {
        const file = byName.get(src.replace(/^\.\//, ''));
        return file ? `<script>\n${file.code}\n</script>` : tag;
      }
    );
    if (/<html[\s>]/i.test(html)) return html;
  }

  const dark = options.theme === 'dark';
  const body = primary.language === 'html'
    ? html
    : primary.language === 'css'
      ? `<div class="preview-css-note">CSS preview — showing the stylesheet's own demo elements.</div>${primary.code.includes('{') ? '' : escapeHtml(css)}`
      : `<pre id="__soham_out"></pre><script>\n${js}\n</script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(primary.filename)} · SOHAM preview</title>
<style>
  :root { color-scheme: ${dark ? 'dark' : 'light'}; }
  html, body { margin: 0; padding: 16px; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: ${dark ? '#0b1220' : '#ffffff'}; color: ${dark ? '#e6edf7' : '#111827'}; }
  pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.55; white-space: pre-wrap; margin: 0; }
  .preview-css-note { font-size: 12px; opacity: .65; margin-bottom: 12px; }
  ${css}
</style>
</head>
<body>
${body}
<script>
  // Console output from the previewed code is mirrored into the page.
  (function () {
    var out = document.getElementById('__soham_out');
    var original = console.log;
    console.log = function () {
      original.apply(console, arguments);
      if (!out) return;
      out.textContent += Array.prototype.map.call(arguments, function (value) {
        try { return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value); }
        catch (e) { return String(value); }
      }).join(' ') + '\\n';
    };
    window.addEventListener('error', function (event) {
      if (!out) return;
      out.textContent += '⚠ ' + (event.message || 'Script error') + '\\n';
    });
  })();
</script>
</body>
</html>`;
}

const MIME_TYPES: Record<string, string> = {
  html: 'text/html;charset=utf-8', css: 'text/css;charset=utf-8', scss: 'text/plain;charset=utf-8',
  javascript: 'text/javascript;charset=utf-8', jsx: 'text/plain;charset=utf-8',
  typescript: 'text/plain;charset=utf-8', tsx: 'text/plain;charset=utf-8',
  json: 'application/json;charset=utf-8', python: 'text/x-python;charset=utf-8',
  markdown: 'text/markdown;charset=utf-8', text: 'text/plain;charset=utf-8',
  plaintext: 'text/plain;charset=utf-8', csv: 'text/csv;charset=utf-8', svg: 'image/svg+xml',
  xml: 'application/xml;charset=utf-8', yaml: 'text/yaml;charset=utf-8',
};

export function mimeForLanguage(language: string): string {
  return MIME_TYPES[language] ?? 'text/plain;charset=utf-8';
}

/** The exact bytes the Download button saves for one code block. */
export function buildDownloadBlob(file: CodeFile, allFiles: CodeFile[] = []): Blob {
  // A downloaded HTML answer is made self-contained, so opening the saved file
  // runs even when the reply also contained its CSS and JS.
  if (file.language === 'html' && allFiles.length > 1) {
    return new Blob([buildPreviewHtml(file, allFiles)], {type: mimeForLanguage('html')});
  }
  return new Blob([file.code], {type: mimeForLanguage(file.language)});
}

/** Saves a blob under `filename` in the browser. */
export function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on the next tick so Safari has picked the URL up.
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ── Charts from reply tables ─────────────────────────────────────────────────

export interface ReplyTable {
  headers: string[];
  rows: string[][];
}

/** Markdown tables in a reply (GFM pipes, with a separator row). */
export function extractTables(markdown: string): ReplyTable[] {
  const tables: ReplyTable[] = [];
  const lines = markdown.split('\n');
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map(cell => cell.trim().replace(/[*_`]/g, ''));

  for (let i = 0; i < lines.length - 1; i += 1) {
    const header = lines[i];
    const separator = lines[i + 1];
    if (!header.includes('|') || !/^\s*\|?[\s:-]*-[\s|:-]*$/.test(separator)) continue;

    const headers = cells(header);
    const rows: string[][] = [];
    let j = i + 2;
    while (j < lines.length && lines[j].includes('|') && lines[j].trim().length > 0) {
      rows.push(cells(lines[j]));
      j += 1;
    }
    if (rows.length >= 2) tables.push({headers, rows});
    i = j - 1;
  }
  return tables;
}

function parseNumber(cell: string): number | null {
  const cleaned = cell.replace(/[₹$€£,\s]/g, '').replace(/%$/, '');
  if (!/^-?\d+(\.\d+)?%?$/.test(cleaned)) return null;
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? value : null;
}

/** The first numeric column of the first table that has one. */
export function chartFromReply(markdown: string, title: string): Omit<ChartWidget, 'type' | 'id'> | null {
  for (const table of extractTables(markdown)) {
    if (table.headers.length < 2) continue;

    const labelIndex = 0;
    let valueIndex = -1;
    for (let column = 1; column < table.headers.length; column += 1) {
      const numeric = table.rows.filter(row => parseNumber(row[column] ?? '') !== null).length;
      if (numeric >= Math.max(2, Math.ceil(table.rows.length * 0.6))) {
        valueIndex = column;
        break;
      }
    }
    if (valueIndex < 0) continue;

    const usable = table.rows
      .map(row => ({label: (row[labelIndex] ?? '').slice(0, 24), value: parseNumber(row[valueIndex] ?? '')}))
      .filter((point): point is {label: string; value: number} => point.value !== null)
      .slice(0, 12);
    if (usable.length < 2) continue;

    const unit = /%/.test(table.rows[0]?.[valueIndex] ?? '') ? '%' : undefined;
    return {
      title,
      kind: usable.length > 6 ? 'line' : 'bar',
      labels: usable.map(point => point.label),
      values: usable.map(point => point.value),
      unit,
    };
  }
  return null;
}

// ── SVG pictures in a reply ──────────────────────────────────────────────────

/** A complete, safe inline SVG in the reply (models sometimes draw diagrams). */
export function extractSvg(markdown: string): string | null {
  const svgLanguage = markdown.match(/```svg\s*\n([\s\S]*?)```/i)?.[1];
  const inline = markdown.match(/<svg[\s\S]*?<\/svg>/i)?.[0];
  const candidate = (svgLanguage ?? inline ?? '').trim();
  if (!candidate || candidate.length > 200_000) return null;
  if (/<script[\s>]/i.test(candidate) || /\son\w+\s*=/i.test(candidate)) return null;
  if (!/^<svg[\s>]/i.test(candidate) && !svgLanguage) return null;
  return candidate.startsWith('<svg') ? candidate : `<svg xmlns="http://www.w3.org/2000/svg">${candidate}</svg>`;
}

// ── News and events ──────────────────────────────────────────────────────────

/**
 * The news widget for a message, or null when the turn had no headlines.
 *
 * Re-validated here rather than trusted: `chat-news.ts` is the only reader, and
 * a message restored from IndexedDB may predate today's caps.
 */
export function newsWidgetFromDigest(news: MessageNews | null | undefined): NewsWidget | null {
  if (!news || !Array.isArray(news.items) || news.items.length === 0) return null;
  const items = news.items
    .filter(item => item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url))
    .slice(0, 6);
  if (items.length === 0) return null;
  return {
    type: 'news',
    id: 'news',
    items,
    ...(news.query ? {query: news.query} : {}),
    ...(news.fetchedAt ? {fetchedAt: news.fetchedAt} : {}),
  };
}

/**
 * The events widget for a reply, or null when the reply states no dates.
 *
 * "Events" here means rows with a date the reader could put in a calendar. A
 * reply that merely mentions a date in prose gets nothing — see chat-events.ts
 * for why that boundary is drawn there.
 */
export function eventsWidgetFromReply(content: string, now = Date.now()): EventsWidget | null {
  const items = eventsFromReply(content, now);
  return items.length > 0 ? {type: 'events', id: 'events', items} : null;
}

// ── Assembling a message's widgets ───────────────────────────────────────────

export interface WidgetBuildInput {
  /** The finished reply text. */
  content: string;
  intent: WidgetIntent;
  /** Live server-clock sync, when the reply already has it. */
  clock?: Omit<ClockWidget, 'type' | 'id'> | null;
  /** Image URL returned by the backend for an image request. */
  imageUrl?: string;
  /** Structured headlines from the backend's `news` event, when there were any. */
  news?: MessageNews | null;
}

/**
 * The widgets a finished reply shows, in order: clock, timer, image, chart,
 * code. Code is added by the message renderer from the live text so it also
 * previews while streaming; `inferWidgetsFromReply` covers saved messages.
 */
export function inferWidgetsFromReply({content, intent, clock, imageUrl, news}: WidgetBuildInput): ChatWidget[] {
  const widgets: ChatWidget[] = [];

  if (intent.clock) {
    widgets.push({
      type: 'clock',
      id: 'clock',
      source: clock?.source ?? 'device',
      offsetMs: clock?.offsetMs ?? 0,
      syncedAt: clock?.syncedAt ?? Date.now(),
      timezoneLabel: clock?.timezoneLabel ?? SOHAM_TIME_ZONE_LABEL,
    });
  }

  if (intent.timerSeconds !== null) {
    widgets.push({
      type: 'timer',
      id: 'timer',
      seconds: intent.timerSeconds,
      label: intent.timerSeconds >= 60
        ? `${Math.round(intent.timerSeconds / 60)} minute timer`
        : `${intent.timerSeconds} second timer`,
    });
  }

  if (imageUrl) {
    widgets.push({type: 'image', id: 'image', kind: 'url', title: 'Generated image', src: imageUrl});
  }

  // Headlines and an agenda are read from the turn, not asked for. Both stay
  // quiet when the turn has nothing to put in them.
  const newsWidget = newsWidgetFromDigest(news);
  if (newsWidget) widgets.push(newsWidget);

  const eventsWidget = eventsWidgetFromReply(content);
  if (eventsWidget) widgets.push(eventsWidget);

  if (intent.chart) {
    const chart = chartFromReply(content, 'Chart from the answer');
    if (chart) widgets.push({type: 'chart', id: 'chart', ...chart});
  }

  if (!imageUrl) {
    const svg = extractSvg(content);
    if (svg) widgets.push({type: 'image', id: 'svg', kind: 'svg', title: 'Diagram', svg});
  }

  const wantsCode = intent.codeLanguage !== null || intent.html || intent.download;
  if (wantsCode) {
    const files = extractCodeFiles(content);
    const primary = pickPrimaryFile(files);
    if (primary) {
      widgets.push({
        type: 'code',
        id: 'code',
        language: primary.language,
        filename: primary.filename,
        code: primary.code,
        extraFiles: files
          .filter(file => file !== primary)
          .map(file => ({filename: file.filename, language: file.language, code: file.code})),
      });
    }
  }

  return widgets;
}

/**
 * The widgets a saved reply shows after a reload. There is no intent stored,
 * so this reads only the reply itself and stays conservative: a clock is added
 * when the reply states SOHAM's IST time, code when it has a fenced block.
 */
export function widgetsForStoredMessage(content: string, imageUrl?: string, news?: MessageNews | null): ChatWidget[] {
  const widgets: ChatWidget[] = [];

  const newsWidget = newsWidgetFromDigest(news);
  if (newsWidget) widgets.push(newsWidget);

  const eventsWidget = eventsWidgetFromReply(content);
  if (eventsWidget) widgets.push(eventsWidget);

  if (imageUrl) {
    widgets.push({type: 'image', id: 'image', kind: 'url', title: 'Generated image', src: imageUrl});
  }

  const isClockAnswer =
    /\b(IST|India Standard Time|Asia\/Kolkata)\b/.test(content) &&
    /\b\d{1,2}:\d{2}(:\d{2})?\s*(IST|AM|PM)?\b/.test(content);

  if (isClockAnswer && content.length < 600) {
    widgets.push({
      type: 'clock',
      id: 'clock',
      source: 'server',
      offsetMs: 0,
      syncedAt: Date.now(),
      timezoneLabel: SOHAM_TIME_ZONE_LABEL,
    });
  }

  // Old replies did not store what the user asked for. A single, substantial
  // code block with a language tag is a code answer and gets the widget; small
  // snippets inside explanations stay inline.
  const files = extractCodeFiles(content);
  const [only] = files;
  const isCodeAnswer =
    files.length === 1 &&
    Boolean(only.language) &&
    (only.code.length > 160 || only.language === 'html');
  if (only && isCodeAnswer) {
    widgets.push({
      type: 'code',
      id: 'code',
      language: only.language,
      filename: only.filename,
      code: only.code,
    });
  }

  return widgets;
}

// ── Storing and restoring what a reply asked for ─────────────────────────────

import type {MessageWidgetIntent} from './types';

/** The part of a message's widget intent that is saved with it. */
export function toStoredIntent(intent: WidgetIntent): MessageWidgetIntent | undefined {
  const stored: MessageWidgetIntent = {
    clock: intent.clock || undefined,
    timerSeconds: intent.timerSeconds ?? undefined,
    codeLanguage: intent.codeLanguage ?? undefined,
    html: intent.html || undefined,
    image: intent.image || undefined,
    chart: intent.chart || undefined,
    download: intent.download || undefined,
    video: intent.video || undefined,
  };
  return Object.values(stored).some(Boolean) ? stored : undefined;
}

/** Turns a saved message's intent back into what the renderer understands. */
export function fromStoredIntent(stored: MessageWidgetIntent | undefined | null): WidgetIntent {
  if (!stored) return NO_INTENT;
  const timerSeconds = typeof stored.timerSeconds === 'number' ? stored.timerSeconds : null;
  return {
    clock: Boolean(stored.clock),
    timerSeconds,
    timerRequested: timerSeconds !== null,
    codeLanguage: stored.codeLanguage ?? null,
    html: Boolean(stored.html),
    image: Boolean(stored.image),
    chart: Boolean(stored.chart),
    download: Boolean(stored.download),
    video: Boolean(stored.video),
    build: Boolean(stored.codeLanguage || stored.html),
  };
}
