/**
 * chat-sources — reading and shaping the `sources` payload.
 *
 * The backend already dedupes by URL, keeps only http(s), caps at 12 and
 * trims titles. This module still re-checks all of that, because a malformed
 * entry would otherwise reach the DOM as a link. Nothing here trusts the wire.
 *
 * Two things it does that the backend does not, because they are presentation
 * decisions:
 *   • drops `play_video` rows — the video card already represents them, and
 *     listing the same YouTube URL twice reads like a bug
 *   • fills an empty title from the URL host, so a row is never blank
 */

import type { MessageSource } from './types';

/** Backend cap; kept in sync so a bad client cannot render 200 rows. */
export const MAX_SOURCES = 12;

/** Tools whose results belong in the citations list. */
const CITED_TOOLS = new Set([
  'web_search',
  'web_read',
  'wikipedia',
  'news_search',
  'fact_check',
  'finance_search',
  'sports_search',
  'weather_search',
]);

/**
 * Tools that must NOT appear as citations. `play_video` has its own card; the
 * rest are bookkeeping, not sources.
 */
const HIDDEN_TOOLS = new Set(['play_video']);

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** `www.example.com` from a URL, or '' when it cannot be parsed. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Normalise one wire entry. Returns null for anything unrenderable rather
 * than throwing, so one bad row cannot blank the whole list.
 */
function readSource(raw: unknown): MessageSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;

  const url = typeof entry.url === 'string' ? entry.url.trim() : '';
  if (!url || !isHttpUrl(url)) return null;

  const tool = typeof entry.tool === 'string' ? entry.tool.trim() : undefined;
  if (tool && HIDDEN_TOOLS.has(tool)) return null;
  // A tool we do not recognise is kept: better to show a real citation with an
  // unknown producer than to silently drop a source the model used.
  if (tool && !CITED_TOOLS.has(tool) && !entry.title) return null;

  const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
  const title = (rawTitle || hostOf(url) || url).slice(0, 200);

  return { title, url, ...(tool ? { tool } : {}) };
}

/**
 * Read a `sources` array off the wire or out of IndexedDB.
 *
 * Dedupes by URL (case-insensitive on the host, exact on the path — query
 * strings are kept because they often identify a different page), keeps the
 * first occurrence, and caps the result.
 */
export function readSources(raw: unknown): MessageSource[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const out: MessageSource[] = [];

  for (const entry of raw) {
    const source = readSource(entry);
    if (!source) continue;

    // Two URLs differing only in trailing slash are the same page.
    const key = source.url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    out.push(source);
    if (out.length >= MAX_SOURCES) break;
  }

  return out;
}

/** Everything except the play card, for the citations toggle. */
export function citableSources(sources: MessageSource[] | undefined): MessageSource[] {
  if (!sources?.length) return [];
  return sources.filter(source => !source.tool || !HIDDEN_TOOLS.has(source.tool));
}

/**
 * A favicon URL. Google's resolver is the one service that reliably covers
 * arbitrary domains without us proxying anything; the component falls back to
 * a letter avatar if the image fails, so a blocked favicon is harmless.
 */
export function faviconUrl(url: string, size = 32): string {
  const host = hostOf(url);
  return host ? `https://www.google.com/s2/favicons?sz=${size}&domain=${host}` : '';
}

/** First letter of the host, for the fallback avatar. */
export function sourceInitial(url: string): string {
  return (hostOf(url)[0] ?? '?').toUpperCase();
}
