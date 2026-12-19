/**
 * Session memory — the fallback that keeps a conversation from resetting.
 *
 * ── The problem it solves ───────────────────────────────────────────────────
 *
 * Device memory is the source of truth, and it lives in the browser. But the
 * browser is not always able to send it: a second tab opened before the store
 * has loaded, a request retried after a reload, a platform where IndexedDB is
 * blocked by the user's privacy settings. In each of those cases the turn
 * arrives with no memory at all, and the assistant goes blank mid-conversation —
 * the exact failure a reader notices most.
 *
 * So the server keeps a **short-lived, per-session scratchpad**: the facts this
 * session has already been told, held for minutes and then gone.
 *
 * ── Why this is not a user store ───────────────────────────────────────────
 *
 *   • **Keyed by a secret the client holds.** The browser generates a random
 *     session key; the server hashes it and never logs or echoes the raw value.
 *     Without that key there is no way to name an entry — there is no uid index,
 *     no listing, no enumeration.
 *   • **In-process only.** Nothing is written to Supabase, Pinecone or disk, so
 *     it cannot outlive the process, survive a deploy, or leak through a backup.
 *   • **Expires.** Thirty minutes after the last turn, an entry is gone.
 *   • **Capped.** A bounded number of sessions and facts, evicted oldest-first,
 *     so one caller cannot grow the process without limit.
 *   • **Not an authority.** It is only ever consulted when the request carried
 *     no memory of its own, and it is merged *behind* whatever the device sent.
 *
 * The consequence worth stating plainly: this is why two people can share a
 * deployment and never share memory. There is no lookup that answers "what does
 * user X know" — only "what did *this session key* say", and the caller must
 * already hold the key to ask.
 */

import { createHash } from 'crypto';

import { mergeClientMemories, type ClientMemory } from './client-memory';

const TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 400;
const MAX_ITEMS = 24;

interface SessionEntry {
  items: ClientMemory[];
  touchedAt: number;
}

const sessions = new Map<string, SessionEntry>();

/**
 * A session key is a client-generated random token.
 *
 * Constrained to URL-safe base64/hex-ish characters with a real minimum length:
 * short keys would be guessable, and the key *is* the authorisation.
 */
export function isValidSessionKey(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 16 && raw.length <= 128 && /^[A-Za-z0-9_-]+$/.test(raw);
}

/** Hash so the raw secret is never kept in process memory or a heap dump. */
function keyFor(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function purge(now: number): void {
  for (const [key, entry] of sessions) {
    if (now - entry.touchedAt > TTL_MS) sessions.delete(key);
  }
  // Map preserves insertion order; the oldest insert is the first key.
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
}

/** Merge facts into a session's scratchpad. Silently ignores an invalid key. */
export function rememberForSession(sessionKey: unknown, items: ClientMemory[]): void {
  if (!isValidSessionKey(sessionKey) || items.length === 0) return;

  const now = Date.now();
  purge(now);

  const key = keyFor(sessionKey);
  const existing = sessions.get(key)?.items ?? [];
  const { memories } = mergeClientMemories(existing, items, MAX_ITEMS);

  sessions.set(key, { items: memories, touchedAt: now });
}

/** Facts this session has already been told, newest last. Empty without a key. */
export function recallSessionMemory(sessionKey: unknown): ClientMemory[] {
  if (!isValidSessionKey(sessionKey)) return [];

  const now = Date.now();
  purge(now);

  const entry = sessions.get(keyFor(sessionKey));
  if (!entry) return [];

  entry.touchedAt = now;
  return entry.items.map(item => ({ ...item }));
}

/** Drop a session explicitly (sign-out, "clear this conversation"). */
export function forgetSession(sessionKey: unknown): void {
  if (!isValidSessionKey(sessionKey)) return;
  sessions.delete(keyFor(sessionKey));
}

/** Observability without exposing contents or keys. */
export function sessionMemoryStats(): { sessions: number } {
  purge(Date.now());
  return { sessions: sessions.size };
}

/** Test hook — the Map is module state and must be resettable. */
export function __resetSessionMemoryForTests(): void {
  sessions.clear();
}
