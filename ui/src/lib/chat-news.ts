/**
 * chat-news — reading and shaping the `news` payload.
 *
 * The backend builds the digest (`server/core/news-digest.ts`): deduped by URL,
 * http(s) only, capped, with a publication time only when the provider gave a
 * believable one. This module re-checks all of it, because a stored row or a
 * wire entry that predates today's rules must not reach the DOM as a link.
 *
 * Presentation decisions live here, not in the component:
 *   • a missing publisher falls back to the host, then to the URL — a card is
 *     never blank
 *   • a publication time in the future, or before 2000, is dropped rather than
 *     rendered as "in 3 hours" or "26 years ago"
 *   • the item cap matches the server, so a tampered payload cannot render a
 *     wall of headlines
 */

import type { MessageNews, MessageNewsItem } from './types';
import { hostOf } from './chat-sources';

/** Client renders at most this many; kept in sync with the server digest. */
export const MAX_NEWS_ITEMS = 6;

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function readPublisher(raw: unknown, url: string): string {
  const named = typeof raw === 'string' ? raw.trim() : '';
  if (named) return named.slice(0, 80);
  return (hostOf(url) || url).slice(0, 80);
}

function readPublishedAt(raw: unknown, now: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  if (raw > now + 60 * 60_000) return undefined;
  if (raw < Date.UTC(2000, 0, 1)) return undefined;
  return raw;
}

/** One wire/stored entry, or null when it cannot be rendered honestly. */
export function readNewsItem(raw: unknown, now = Date.now()): MessageNewsItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;

  const url = typeof entry.url === 'string' ? entry.url.trim() : '';
  if (!url || !isHttpUrl(url)) return null;

  const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : '';
  const publisher = readPublisher(entry.publisher, url);
  if (!title && !publisher) return null;

  const publishedAt = readPublishedAt(entry.publishedAt, now);
  return {
    title: (title || publisher).slice(0, 200),
    url,
    publisher,
    ...(publishedAt !== undefined ? { publishedAt } : {}),
  };
}

/**
 * Read a `news` payload off the wire or out of IndexedDB.
 *
 * Returns null when nothing usable survives, so the message simply has no news
 * panel instead of an empty one.
 */
export function readNews(raw: unknown, now = Date.now()): MessageNews | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  if (!Array.isArray(entry.items)) return null;

  const seen = new Set<string>();
  const items: MessageNewsItem[] = [];

  for (const candidate of entry.items) {
    const item = readNewsItem(candidate, now);
    if (!item) continue;

    const key = item.url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    items.push(item);
    if (items.length >= MAX_NEWS_ITEMS) break;
  }

  if (items.length === 0) return null;

  const query = typeof entry.query === 'string' && entry.query.trim() ? entry.query.trim().slice(0, 200) : undefined;
  const fetchedAt = typeof entry.fetchedAt === 'string' && !Number.isNaN(Date.parse(entry.fetchedAt))
    ? new Date(Date.parse(entry.fetchedAt)).toISOString()
    : undefined;

  return { items, ...(query ? { query } : {}), ...(fetchedAt ? { fetchedAt } : {}) };
}

/**
 * "2h ago", "3 days ago", "just now" — an honest age for a headline.
 *
 * Undated items return '' so the card shows no time instead of inventing one.
 * The words are deliberately short: this sits on one line next to a publisher.
 */
export function newsAge(publishedAt: number | undefined, now = Date.now()): string {
  if (typeof publishedAt !== 'number' || !Number.isFinite(publishedAt)) return '';
  const delta = now - publishedAt;
  if (delta < 0) return 'just now';
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks <= 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}
