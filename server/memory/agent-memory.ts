import { randomUUID } from 'crypto';

export interface CrossDeviceMessage {
  role: 'user' | 'assistant';
  content: string;
  created_at?: string;
}

interface VectorMatch {
  id: string;
  score?: number;
  metadata?: Record<string, unknown>;
  data?: string;
}

function getSupabaseConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    key: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  };
}

function isSupabaseConfigured(): boolean {
  const cfg = getSupabaseConfig();
  return Boolean(cfg.url && cfg.key);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { cache: _cache, ...rest } = init as any;
    return await fetch(url, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

// ─── Embeddings ───────────────────────────────────────────────────────────────
// Shared implementation (dimension-pinned, see ./embeddings for the why).
export { generateEmbedding, hashEmbedding } from './embeddings';
import { generateEmbedding } from './embeddings';
// ─── Cross-device history (Supabase) ─────────────────────────────────────────

export async function loadCrossDeviceHistory(userId?: string, limit = 8): Promise<CrossDeviceMessage[]> {
  if (!userId || !isSupabaseConfigured()) return [];
  const { url, key } = getSupabaseConfig();
  const endpoint =
    `${url}/rest/v1/chat_history?user_id=eq.${encodeURIComponent(userId)}` +
    `&select=user_id,role,content,created_at&order=created_at.desc&limit=${Math.max(1, Math.min(limit, 20))}`;
  try {
    const response = await fetchWithTimeout(endpoint, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!response.ok) return [];
    const rows = (await response.json()) as CrossDeviceMessage[];
    const ordered = rows
      .filter(row => (row as CrossDeviceMessage & { user_id?: string }).user_id === userId
        && (row.role === 'user' || row.role === 'assistant')
        && typeof row.content === 'string')
      .reverse() // the query asks newest-first; the model needs oldest-first
      .map(({ role, content, created_at }) => ({ role, content, created_at }));
    return repairTurnOrder(ordered);
  } catch {
    return [];
  }
}

/**
 * Put a turn back in the order it happened.
 *
 * Rows were written two at a time in one insert, so the database stamped the
 * question and the answer with the *same* `created_at` — and a tie has no
 * defined order. Read back, that means the model can be handed an answer before
 * the question it answers, which is the server-side half of the inversion the
 * exported transcripts show in the UI.
 *
 * New rows are now stamped 1 ms apart (see `persistCrossDeviceHistory`), but
 * everything already stored keeps its tie, so the pair is repaired on the way
 * out as well. Only same-instant assistant→user pairs are touched: a real
 * ordering, however odd, is left alone.
 */
export function repairTurnOrder<T extends { role: string; created_at?: string }>(rows: T[]): T[] {
  const out = [...rows];
  for (let i = 1; i < out.length; i++) {
    const previous = out[i - 1];
    const current = out[i];
    const sameInstant = Boolean(previous.created_at) && previous.created_at === current.created_at;
    if (sameInstant && previous.role === 'assistant' && current.role === 'user') {
      out[i - 1] = current;
      out[i] = previous;
    }
  }
  return out;
}

export async function persistCrossDeviceHistory(
  userId: string | undefined,
  userMessage: string,
  assistantMessage: string,
  metadata?: Record<string, unknown>
): Promise<void> {
  if (!userId || !isSupabaseConfigured()) return;
  const { url, key } = getSupabaseConfig();
  /*
   * Explicit, staggered timestamps.
   *
   * Left to the column default, both rows of a turn were stamped by the same
   * statement and came back with the same instant, so reading the history gave
   * the model a coin-flip on whether the answer preceded its question. A
   * millisecond is enough to make the order a fact rather than a tie.
   */
  const turnStartedAt = Date.now();
  const records = [
    {
      user_id: userId,
      role: 'user',
      content: userMessage,
      created_at: new Date(turnStartedAt).toISOString(),
      metadata: metadata || {},
    },
    {
      user_id: userId,
      role: 'assistant',
      content: assistantMessage,
      created_at: new Date(turnStartedAt + 1).toISOString(),
      metadata: metadata || {},
    },
  ];
  try {
    await fetchWithTimeout(`${url}/rest/v1/chat_history`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: key,
        Authorization: `Bearer ${key}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(records),
    });
  } catch {
    // fail open
  }
}

// ─── RAG context (Pinecone Vector) ─────────────────────────────────────────────

/**
 * Query Pinecone Vector for semantically similar past messages.
 * Uses real Google embeddings when available, hash-embedding as fallback.
 * Applies recency weighting: recent memories score higher.
 */
export { queryRagContext, upsertRagMemory } from './enhanced-rag';
