/**
 * The `/memory/extract` request and response, in one place.
 *
 * Both halves of this contract had drifted apart from the server:
 *
 *   • the request sent `assistantMessage`, but the route read only
 *     `assistantResponse`, so every call answered `400 Missing required
 *     fields` and memory extraction never ran;
 *   • the response was read as `{memories: [{content, category}]}`, but the
 *     route answered `{extracted: <number>}`, so even a successful extraction
 *     wrote nothing to the local store.
 *
 * Keeping the shape here means the next drift is a failing unit test rather
 * than a silent 400 in a browser console.
 */

/** The four categories the local (IndexedDB) memory store understands. */
export type LocalMemoryCategory = 'preference' | 'fact' | 'context' | 'skill';

export interface MemoryExtractPayload {
  userMessage: string;
  assistantResponse: string;
  userId: string;
}

/**
 * The server's field name is `assistantResponse` (see
 * `server/docs/USER_DATA_ISOLATION.md` and `ui/docs/MEMORY_SYSTEM_COMPLETE.md`).
 *
 * `userId` is still sent: the route takes it in the body and checks it against
 * the verified token. Sending it is a claim; the token is the proof.
 */
export function buildMemoryExtractPayload(
  userMessage: string,
  assistantResponse: string,
  userId: string,
): MemoryExtractPayload {
  return { userMessage, assistantResponse, userId };
}

/**
 * The device-only request: same fields, and **no `userId`**.
 *
 * A browser the backend cannot verify has no owner to name, and naming one it
 * cannot prove is exactly what the private routes reject. The memories come
 * back to be stored on the device (see `lib/device-memory.ts`), so the server
 * never needs to know who asked.
 */
export interface DeviceMemoryExtractPayload {
  userMessage: string;
  assistantResponse: string;
}

export function buildDeviceMemoryExtractPayload(
  userMessage: string,
  assistantResponse: string,
): DeviceMemoryExtractPayload {
  return { userMessage, assistantResponse };
}

const LOCAL_CATEGORIES: readonly LocalMemoryCategory[] = ['preference', 'fact', 'context', 'skill'];

/** Upper bound on memories mirrored locally from one turn. */
const MAX_LOCAL_MEMORIES = 20;
/** Length the local store keeps per memory. */
const MAX_LOCAL_MEMORY_CHARS = 120;

/**
 * Read `{memories: [{content, category}]}` without trusting it.
 *
 * Anything unrecognised is dropped rather than guessed at: a malformed entry
 * that reached IndexedDB would be replayed into every later prompt.
 */
export function readExtractedMemories(
  body: unknown,
): Array<{content: string; category: LocalMemoryCategory}> {
  const list = (body as {memories?: unknown} | null)?.memories;
  if (!Array.isArray(list)) return [];

  const out: Array<{content: string; category: LocalMemoryCategory}> = [];
  const seen = new Set<string>();

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rawContent = (entry as {content?: unknown}).content;
    if (typeof rawContent !== 'string') continue;
    const content = rawContent.trim().slice(0, MAX_LOCAL_MEMORY_CHARS);
    if (!content) continue;

    // Case-insensitive, and unknown categories fall back to a plain fact.
    const rawCategory = (entry as {category?: unknown}).category;
    const lowered = typeof rawCategory === 'string' ? rawCategory.trim().toLowerCase() : '';
    const category =
      (LOCAL_CATEGORIES as readonly string[]).includes(lowered)
        ? (lowered as LocalMemoryCategory)
        : 'fact';

    const key = `${category}:${content}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({content, category});
    if (out.length >= MAX_LOCAL_MEMORIES) break;
  }

  return out;
}
