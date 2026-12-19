/**
 * `/api/agent/model` and `/api/agent/models` — hosted model calls for the harness.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ── Why a route exists instead of reusing `/api/chat` ──────────────────────
 *
 * The harness makes dozens of small, tightly-specified calls per run: plan, one
 * per step, one to review, one to summarize. `/api/chat` is the wrong tool for
 * that. It runs the full orchestration pipeline — intent detection, tool
 * planning, live-data fetching, memory injection, persistence — around every
 * request, which would (a) triple the latency of a step, (b) inject SOHAM's own
 * persona and tools into a harness that has its own, and (c) record a hundred
 * "conversations" per run that nobody asked for.
 *
 * So this route is deliberately dumb: one prompt in, one completion out, through
 * the same registry and fallback machinery as everything else. It is the model
 * layer, not the product layer.
 *
 * ── What it will not do ────────────────────────────────────────────────────
 *
 *   • store anything — no conversation rows, no memory extraction, no profile;
 *   • read anything about a user — there is no user here, only a prompt;
 *   • accept an unbounded request — prompt, history and output are all capped,
 *     and the caps are below the smallest context window in the registry so a
 *     request cannot be rejected by a model for size after we have paid for it.
 *
 * ── The key question ──────────────────────────────────────────────────────
 *
 * Callers reach this through the Next.js proxy, which attaches `SOHAM_API_KEY`
 * server-side. The browser never holds it. That is the same trust boundary as
 * every other route: the app is authenticated, the person may be anonymous, and
 * nothing personal is involved.
 */

import type { Request, Response } from 'express';

import { generateWithSmartFallback } from '../routing/smart-fallback';
import { getModelRegistry } from '../routing/model-registry';
import type { MessageData } from '../adapters/types';

/** Caps. Chosen to fit the smallest window in the registry with room to spare. */
const MAX_SYSTEM_CHARS = 16_000;
const MAX_PROMPT_CHARS = 24_000;
const MAX_HISTORY_TURNS = 24;
const MAX_TURN_CHARS = 8_000;
const MAX_OUTPUT_TOKENS = 4_096;
const MIN_OUTPUT_TOKENS = 256;

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(numeric)));
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** History arrives from a client, so it is normalised rather than trusted. */
function normaliseHistory(raw: unknown): MessageData[] {
  if (!Array.isArray(raw)) return [];

  return raw
    .slice(-MAX_HISTORY_TURNS)
    .map(entry => {
      const item = (entry ?? {}) as Record<string, unknown>;
      const role = item.role === 'assistant' || item.role === 'model' ? 'model' : 'user';
      const content = asText(item.content).slice(0, MAX_TURN_CHARS);
      return content.trim() ? ({ role, content } as MessageData) : null;
    })
    .filter((entry): entry is MessageData => entry !== null);
}

/* ─── POST /api/agent/model ───────────────────────────────────────────────── */

export async function agentModelHandler(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  res.setHeader('Cache-Control', 'no-store');

  const body = (req.body ?? {}) as Record<string, unknown>;

  // The prompt may arrive as `prompt` (the harness's convention) or as the last
  // user turn of `history` (what a caller who already has a transcript sends).
  const history = normaliseHistory(body.history);
  const lastUserTurn = [...history].reverse().find(entry => entry.role === 'user');
  const promptRaw =
    asText(body.prompt) ||
    (typeof lastUserTurn?.content === 'string' ? lastUserTurn.content : '') ||
    '';
  const prompt = promptRaw.slice(0, MAX_PROMPT_CHARS).trim();

  if (!prompt) {
    res.status(400).json({
      success: false,
      error: 'MISSING_PROMPT',
      message: 'A non-empty "prompt" is required.',
    });
    return;
  }

  const system = asText(body.system).slice(0, MAX_SYSTEM_CHARS);
  const temperature = Math.min(1.5, Math.max(0, Number(body.temperature ?? 0.3) || 0.3));
  const maxOutputTokens = clamp(body.maxTokens, MIN_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS, 1_024);

  // History already carries the conversation; sending the last user turn twice
  // is the classic double-echo bug in this kind of route.
  const historyWithoutLast =
    history.length > 0 && history[history.length - 1].content === prompt ? history.slice(0, -1) : history;

  const registry = getModelRegistry();
  const available = registry.getAvailableModels();

  if (available.length === 0) {
    res.status(503).json({
      success: false,
      error: 'NO_MODELS',
      message: 'No model providers are configured on this server.',
    });
    return;
  }

  const preferred = asText(body.model);
  const requested = preferred
    ? available.find(model => model.id === preferred || model.modelId === preferred)
    : undefined;

  // Order matters: the caller's choice, then the cheapest capable models, then
  // whatever the registry ranks highest. `generateWithSmartFallback` walks this
  // list and keeps going when a provider is rate-limited or a model is retired.
  const chain = [
    requested?.id,
    ...available
      // General and coding models first: those are what a planning step needs.
      // Conversation-tuned models are the wrong shape for a protocol prompt.
      .filter(model => model.category === 'general' || model.category === 'coding')
      .sort((a, b) => (a.priority ?? 50) - (b.priority ?? 50))
      .map(model => model.id),
    ...available.map(model => model.id),
  ].filter((id): id is string => Boolean(id));

  try {
    const result = await generateWithSmartFallback({
      prompt,
      systemPrompt: system || undefined,
      history: historyWithoutLast,
      modelChain: [...new Set(chain)].slice(0, 6),
      preferredModelId: requested?.id,
      params: { temperature, maxOutputTokens },
    });

    res.json({
      success: true,
      text: result.response.text,
      modelUsed: result.modelUsed,
      fallbackTriggered: result.fallbackTriggered,
      usage: result.response.usage ?? null,
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    // 502, not 500: the server is fine, the upstream model layer failed. The
    // harness treats a 5xx as "try the next model", which is exactly right here.
    res.status(502).json({
      success: false,
      error: 'MODEL_FAILED',
      message,
      elapsedMs: Date.now() - startedAt,
    });
  }
}

/* ─── GET /api/agent/models ───────────────────────────────────────────────── */

/**
 * What this server can actually serve right now.
 *
 * The harness uses it for one thing: showing the person which hosted models are
 * available before they decide whether to bring their own key. Only ids and
 * labels — no prices, no keys, no provider secrets.
 */
export async function agentModelsHandler(_req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  const models = getModelRegistry()
    .getAvailableModels()
    .map(model => ({
      id: model.id,
      label: model.name,
      provider: model.provider,
      category: model.category,
      contextWindow: model.contextWindow,
    }));

  res.json({ success: true, models });
}
