/**
 * device-memory-sync — how a browser's memory reaches the model.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Memory lives in IndexedDB, on this device. That has not changed, and it is the
 * whole reason it is safe: nothing about a person is kept on a server they did
 * not sign in to.
 *
 * What changed is how it travels. It used to be stringified into the outgoing
 * message:
 *
 *   message: "who am I?\n\nSOHAM_CLOCK…\n\nUSER_MEMORY\npref: …"
 *
 * and the backend stripped that trailer before the prompt, precisely because
 * unverifiable text pretending to be context is an injection vector. The effect
 * was that the model never saw the memory at all — so a user who had told SOHAM
 * their name was asked for it again, and the assistant answered "I don't store
 * anything about you", which was, from the model's point of view, true.
 *
 * Now the same facts travel as structured data on requests the backend owns:
 *
 *   POST /chat/stream            { message, history: [...], memory: [...] }
 *   POST /device/memory/turn     { userMessage, assistantResponse, memories }
 *   POST /device/memory/recall   { query, memories }
 *
 * The server sanitises and bounds every field (`server/memory/client-memory.ts`),
 * frames the facts itself, and stores none of it. The browser stays the owner.
 *
 * ── The session key ────────────────────────────────────────────────────────
 *
 * A random value kept in `sessionStorage` — per tab, gone when the tab closes —
 * sent as `X-Session-Key`. The server hashes it and uses it to name a
 * thirty-minute scratchpad it holds in memory (see `server/memory/session-memory.ts`).
 *
 * It exists for one failure: a turn that arrives without memory — a reload
 * mid-conversation, a second tab before the store loads, a browser where
 * IndexedDB is blocked. Without it the assistant goes blank halfway through,
 * which is the failure people notice most.
 *
 * It is not an identity and must never become one: it is not a uid, it is not
 * derived from a uid, and knowing somebody's key gives access to nothing that is
 * stored, because nothing is stored.
 */

import type { DBMemoryEntry } from './indexed-db';
import type { LocalMemoryCategory } from './memory-extract-client';

/** Header the backend reads; kept here so both sides use one string. */
export const SESSION_KEY_HEADER = 'X-Session-Key';

/** sessionStorage key. Per tab, cleared when the tab closes. */
const SESSION_KEY_STORAGE = 'soham.session.key';

/** A fact as it travels: no ids, no timestamps, no owner. */
export interface MemoryPayloadItem {
  content: string;
  category: LocalMemoryCategory;
}

/** Entries the request may carry. Matches `CLIENT_MEMORY_LIMITS.maxItems`. */
export const MAX_PAYLOAD_MEMORIES = 40;

/** Characters per fact. Matches `CLIENT_MEMORY_LIMITS.maxItemChars`. */
export const MAX_PAYLOAD_ITEM_CHARS = 240;

const CATEGORIES: readonly LocalMemoryCategory[] = ['preference', 'fact', 'context', 'skill'];

function isCategory(value: unknown): value is LocalMemoryCategory {
  return typeof value === 'string' && (CATEGORIES as readonly string[]).includes(value);
}

/**
 * Turn stored entries into the request payload.
 *
 * Only enabled entries travel, only the text and category — the `userId` on a
 * stored entry has no business leaving the device, and sending it would invite
 * exactly the cross-user mix-up this whole design exists to prevent.
 */
export function buildMemoryPayload(
  entries: ReadonlyArray<Pick<DBMemoryEntry, 'content' | 'category' | 'enabled'>>,
): MemoryPayloadItem[] {
  const seen = new Set<string>();
  const out: MemoryPayloadItem[] = [];

  for (const entry of entries) {
    if (!entry.enabled) continue;

    const content = (entry.content ?? '').trim().slice(0, MAX_PAYLOAD_ITEM_CHARS);
    if (!content) continue;

    const key = content.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    // `skill` is a client-side category the server treats as a `fact`; both are
    // in the server's accepted set, so nothing is lost in transit.
    out.push({ content, category: isCategory(entry.category) ? entry.category : 'fact' });
    if (out.length >= MAX_PAYLOAD_MEMORIES) break;
  }

  return out;
}

/**
 * The session key for this tab, creating one on first use.
 *
 * Returns `undefined` when storage is unavailable (private mode, blocked
 * cookies). That is not an error: the request still carries memory, and the
 * fallback simply does not apply. A key that is *generated fresh on every call*
 * would be worse than none — it would create a new scratchpad per turn, growing
 * the server's map for no benefit — so the absence is reported honestly.
 */
export function getSessionKey(): string | undefined {
  if (typeof window === 'undefined') return undefined;

  try {
    const existing = window.sessionStorage.getItem(SESSION_KEY_STORAGE);
    if (existing && /^[A-Za-z0-9_-]{16,128}$/.test(existing)) return existing;

    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    window.sessionStorage.setItem(SESSION_KEY_STORAGE, key);
    return key;
  } catch {
    return undefined;
  }
}

/** Headers for any request that carries memory. Empty when there is no key. */
export function sessionHeaders(): Record<string, string> {
  const key = getSessionKey();
  return key ? { [SESSION_KEY_HEADER]: key } : {};
}

/**
 * Ask the backend to fold a finished turn into the list.
 *
 * Returns the merged list when the service answers, or `null` when it does not —
 * a network failure, a 429, a deployment without the route. `null` means "keep
 * what you have", never "clear the memories": losing a turn's extraction is a
 * missed fact, losing the list is the product forgetting the person.
 */
export async function syncFinishedTurn(input: {
  userMessage: string;
  assistantResponse: string;
  memories: ReadonlyArray<MemoryPayloadItem>;
  signal?: AbortSignal;
}): Promise<MemoryPayloadItem[] | null> {
  const body = JSON.stringify({
    userMessage: input.userMessage.slice(0, 8_000),
    assistantResponse: input.assistantResponse.slice(0, 8_000),
    memories: input.memories,
  });

  try {
    const response = await fetch('/api/soham/device/memory/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...sessionHeaders() },
      body,
      signal: input.signal,
    });

    if (!response.ok) return null;

    const data = (await response.json()) as { memories?: unknown };
    if (!Array.isArray(data.memories)) return null;

    // Re-run the local sanitise: the server bounds these too, but a response is
    // input like any other and this is the shape that gets written to storage.
    return buildMemoryPayload(
      data.memories.map(item => {
        const record = (item ?? {}) as { content?: unknown; category?: unknown };
        return {
          content: typeof record.content === 'string' ? record.content : '',
          category: isCategory(record.category) ? record.category : 'fact',
          enabled: true,
        };
      }),
    );
  } catch {
    return null;
  }
}

/** Tell the backend this session is over, so its scratchpad goes with it. */
export async function forgetDeviceSession(): Promise<void> {
  try {
    await fetch('/api/soham/device/memory/session', {
      method: 'DELETE',
      headers: sessionHeaders(),
    });
  } catch {
    // Best-effort: the scratchpad expires on its own within thirty minutes.
  }
}
