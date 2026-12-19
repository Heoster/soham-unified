/**
 * Device memory, server side — three routes, none of which store anything.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The shape of the deal, in one sentence: **the browser owns the memory, the
 * server owns the judgement about it.**
 *
 *   POST   /api/device/memory/recall    pick the facts that matter for this message
 *   POST   /api/device/memory/turn      extract + merge a finished turn into the list
 *   DELETE /api/device/memory/session   forget a session's scratchpad
 *
 * ── Why these are not under `/api/memory` proper ────────────────────────────
 *
 * That prefix is a private namespace: its middleware refuses unauthenticated
 * callers, and that refusal is right, because it protects owner-scoped rows.
 * None of the routes below read or write an owner-scoped row — they take the
 * facts in the request and answer from them — so they must not borrow that gate
 * nor weaken it. They live beside `/api/device/memory/extract`, on non-private
 * paths, and `test:user-isolation` asserts that they cannot name a user, let
 * alone read another one's data.
 *
 * ── Identity ───────────────────────────────────────────────────────────────
 *
 * No token required. A `userId` in the body is **echoed as a label and never
 * used to look anything up** — spoofing it gains an attacker precisely nothing,
 * because there is no per-user store to reach. That is the point of putting the
 * memory in the request: it removes the reason to verify, without removing the
 * verification that protects the parts that still need it.
 *
 * ── Fallbacks ──────────────────────────────────────────────────────────────
 *
 * If a caller sends no memory at all, a short-lived per-session scratchpad is
 * consulted (see `memory/session-memory.ts`): keyed by a client-held secret,
 * in-process, thirty minutes, capped, unlisted. It exists so a reload or a
 * second tab does not blank the assistant mid-conversation — not to be a store.
 */

import type { Request, Response } from 'express';

import { getMemoryExtractionService } from '../../memory/memory-extraction-service';
import {
  CLIENT_MEMORY_LIMITS,
  buildDeviceMemoryBlock,
  mergeClientMemories,
  rankClientMemories,
  sanitizeClientMemories,
  type ClientMemory,
} from '../../memory/client-memory';
import {
  forgetSession,
  isValidSessionKey,
  recallSessionMemory,
  rememberForSession,
} from '../../memory/session-memory';
import { logger } from '../../utils/logger';

/** Header carrying the client-generated session secret. */
export const SESSION_KEY_HEADER = 'x-session-key';

/** Kill switch shared with `/api/device/memory/extract`. */
function deviceMemoryDisabled(): boolean {
  return process.env.SOHAM_DEVICE_MEMORY_DISABLED === '1';
}

function sessionKeyOf(req: Request): string | undefined {
  const raw = req.headers[SESSION_KEY_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return isValidSessionKey(value) ? value : undefined;
}

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
}

/* ─── POST /api/device/memory/recall ──────────────────────────────────────── */

/**
 * Rank a device's facts against this message and return the block to inject.
 *
 * Stateless and deterministic: same input, same order, no network call. The
 * browser may call it before a turn, or simply let the chat route do the same
 * work inline — both paths run this exact function.
 */
export async function recallDeviceMemoriesHandler(req: Request, res: Response): Promise<void> {
  noStore(res);

  if (deviceMemoryDisabled()) {
    res.json({ success: true, disabled: true, recalled: [], block: null });
    return;
  }

  const { query, memories: rawMemories } = (req.body ?? {}) as {
    query?: unknown;
    memories?: unknown;
  };

  const { memories, rejected } = sanitizeClientMemories(rawMemories);
  // Fallback: nothing sent, so use what this session has already been told.
  const source = memories.length > 0 ? memories : recallSessionMemory(sessionKeyOf(req));
  const ranked = rankClientMemories(source, typeof query === 'string' ? query : '', 12);
  const block = buildDeviceMemoryBlock(ranked);

  res.json({
    success: true,
    scope: 'device' as const,
    stored: false as const,
    source: memories.length > 0 ? 'request' : source.length > 0 ? 'session' : 'none',
    recalled: ranked,
    block,
    rejected,
    limits: CLIENT_MEMORY_LIMITS,
  });
}

/* ─── POST /api/device/memory/turn ────────────────────────────────────────── */

/**
 * Finish a turn: extract candidates, merge them into the device's list, and
 * hand the merged list back for the browser to persist.
 *
 * The server never keeps the result. It is the browser's list — the server is
 * just the part that knows how to extract a fact, decide it is a duplicate of an
 * older one, and keep the list inside its cap.
 *
 * The merged list is also written to the session scratchpad, which is what makes
 * the fallback above meaningful: if the next request arrives without memory, the
 * session still knows what was said.
 */
export async function finishDeviceTurnHandler(req: Request, res: Response): Promise<void> {
  noStore(res);

  const { userMessage, assistantResponse, assistantMessage, memories: rawMemories } = (req.body ?? {}) as {
    userMessage?: unknown;
    assistantResponse?: unknown;
    assistantMessage?: unknown;
    memories?: unknown;
  };

  const answer = typeof assistantResponse === 'string' ? assistantResponse : assistantMessage;

  if (typeof userMessage !== 'string' || !userMessage.trim() || typeof answer !== 'string' || !answer.trim()) {
    res.status(400).json({
      success: false,
      error: 'MISSING_TURN',
      message: 'userMessage and assistantResponse are required',
    });
    return;
  }

  const existing = sanitizeClientMemories(rawMemories).memories;
  const sessionKey = sessionKeyOf(req);

  if (deviceMemoryDisabled()) {
    res.json({ success: true, disabled: true, stored: false, memories: existing, added: 0, updated: 0 });
    return;
  }

  let extracted: ClientMemory[] = [];
  try {
    const service = getMemoryExtractionService();
    const result = await service.extractOnly({
      userMessage: userMessage.slice(0, 8_000),
      assistantResponse: answer.slice(0, 8_000),
    });
    extracted = sanitizeClientMemories(result.memories ?? []).memories;
  } catch (error) {
    /*
     * Extraction is an optimisation, not the turn. A failure here must not cost
     * the caller their reply, so it degrades to "nothing new learned" — and the
     * raw turn is never stored, so there is nothing to clean up afterwards.
     */
    logger.warn('[DeviceMemory] Extraction failed; keeping the existing list', {
      error: error instanceof Error ? error.message : String(error),
    });
    res.json({
      success: true,
      scope: 'device',
      stored: false,
      memories: existing,
      added: 0,
      updated: 0,
      extracted: 0,
      degraded: true,
    });
    return;
  }

  const { memories, added, updated } = mergeClientMemories(existing, extracted);

  // Scratchpad only — in-process, TTL'd, keyed by a secret the client holds.
  rememberForSession(sessionKey, memories);

  res.json({
    success: true,
    scope: 'device' as const,
    stored: false as const,
    memories,
    added,
    updated,
    extracted: extracted.length,
    sessionFallback: Boolean(sessionKey),
  });
}

/* ─── DELETE /api/device/memory/session ───────────────────────────────────── */

/**
 * Forget this session's scratchpad.
 *
 * Called when the person clears the conversation or signs out. Everything on the
 * device is theirs to delete in the browser; this deletes the copy the server
 * was holding, which is the only copy the browser cannot reach.
 */
export async function forgetDeviceSessionHandler(req: Request, res: Response): Promise<void> {
  noStore(res);
  forgetSession(sessionKeyOf(req));
  res.json({ success: true, forgotten: true });
}
