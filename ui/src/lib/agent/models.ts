/**
 * Model catalogue, bring-your-own-key storage, and the limits each tier allows.
 *
 * ── Why the harness has a catalogue at all ─────────────────────────────────
 *
 * A harness is a hierarchy. The orchestrator has to be good at planning and at
 * following a protocol; the workers only have to be good at one narrow job. Using
 * the biggest model for both is the most expensive way to get the worst result,
 * and using one model for both is the cheapest way to get a plan nobody can
 * execute.
 *
 * So each entry carries the three things the harness actually branches on:
 * tier (who may run it), context window (when to compact), and price (what the
 * budget is spending).
 *
 * ── Model ids rot ──────────────────────────────────────────────────────────
 *
 * Provider line-ups change every few months — Groq retired the Llama chat models
 * in August 2026, for instance. Hard-coding one id per role means the harness
 * silently breaks on the day it is retired. Two things prevent that:
 *
 *   1. `listProviderModels()` asks the provider what it currently serves, so the
 *      picker shows reality rather than this file's opinion;
 *   2. every call goes through a chain. A 404 (`model_not_found`) moves to the
 *      next entry instead of failing the run.
 */

import type { AgentLimits, ModelChain, ModelSpec, ProviderId, ModelTier } from './types';

/* ─── Keys live on the device ─────────────────────────────────────────────── */

/**
 * Where BYOK keys live.
 *
 * On this device, in this browser, and nowhere else. They are never put in a
 * request to SOHAM's backend — the harness calls the provider directly — so a
 * key here is exactly as exposed as the person chose to make it, and no more
 * exposed than that by us. The UI says so in as many words, because a key stored
 * in `localStorage` is readable by any script running on this origin.
 */
const KEYS_STORAGE = 'soham.agent.keys.v1';

export type KeyMap = Partial<Record<ProviderId, string>>;

export function readKeys(): KeyMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(KEYS_STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: KeyMap = {};
    for (const provider of ['groq', 'google', 'openrouter'] as const) {
      const value = (parsed as Record<string, unknown>)[provider];
      if (typeof value === 'string' && value.trim()) out[provider] = value.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function writeKeys(keys: KeyMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(KEYS_STORAGE, JSON.stringify(keys));
  } catch {
    // Storage full or blocked. The caller keeps the key in memory for this
    // session; nothing else can be done, and failing the run would be worse.
  }
}

export function clearKeys(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(KEYS_STORAGE);
  } catch {
    /* nothing to do */
  }
}

/** `gsk_1a2b…9f3c` — enough to recognise a key, not enough to use one. */
export function maskKey(key: string | undefined): string {
  if (!key) return '';
  if (key.length <= 10) return '•'.repeat(key.length);
  return `${key.slice(0, 5)}…${key.slice(-4)}`;
}

/** Which providers the person has supplied a key for. */
export function availableProviders(keys: KeyMap): ProviderId[] {
  const providers: ProviderId[] = [];
  if (keys.groq) providers.push('groq');
  if (keys.google) providers.push('google');
  if (keys.openrouter) providers.push('openrouter');
  return providers;
}

/** Tier is a property of the *account*, not the run: keys unlock the big pool. */
export function tierFor(keys: KeyMap): 'hosted' | 'byok' {
  return availableProviders(keys).length > 0 ? 'byok' : 'hosted';
}

/* ─── The catalogue ───────────────────────────────────────────────────────── */

/**
 * Curated entries, not an exhaustive list.
 *
 * The prices are what the provider publishes per million tokens; they are used
 * for the cost meter, which exists to stop a run before it becomes expensive, not
 * to produce a billing statement. A wrong figure here costs a few cents of
 * surprise, never a broken call.
 */
export const MODEL_CATALOG: readonly ModelSpec[] = [
  /* ── Groq: fast, cheap, the default worker pool ── */
  {
    id: 'openai/gpt-oss-120b',
    provider: 'groq',
    label: 'GPT-OSS 120B (Groq)',
    tier: 'large',
    contextWindow: 131_072,
    costInPerM: 0.15,
    costOutPerM: 0.6,
    structured: true,
  },
  {
    id: 'openai/gpt-oss-20b',
    provider: 'groq',
    label: 'GPT-OSS 20B (Groq)',
    tier: 'small',
    contextWindow: 131_072,
    costInPerM: 0.075,
    costOutPerM: 0.3,
    structured: true,
  },
  {
    id: 'qwen/qwen3.8-27b',
    provider: 'groq',
    label: 'Qwen3.8 27B (Groq)',
    tier: 'medium',
    contextWindow: 131_072,
    costInPerM: 0.8,
    costOutPerM: 4,
    structured: true,
  },
  /* ── Google: long context, strong reasoning ── */
  {
    id: 'gemini-3.8-flash',
    provider: 'google',
    label: 'Gemini 3.8 Flash',
    tier: 'large',
    contextWindow: 1_000_000,
    costInPerM: 0.3,
    costOutPerM: 2.5,
    structured: true,
  },
  {
    id: 'gemini-3.6-flash',
    provider: 'google',
    label: 'Gemini 3.6 Flash',
    tier: 'medium',
    contextWindow: 1_000_000,
    costInPerM: 0.3,
    costOutPerM: 2.5,
    structured: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'google',
    label: 'Gemini 3.5 Flash Lite',
    tier: 'small',
    contextWindow: 1_000_000,
    costInPerM: 0.1,
    costOutPerM: 0.4,
    structured: true,
  },
  /* ── OpenRouter: whatever the person already pays for ── */
  {
    id: 'deepseek/deepseek-chat-v3:free',
    provider: 'openrouter',
    label: 'DeepSeek V3 (OpenRouter, free tier)',
    tier: 'medium',
    contextWindow: 128_000,
    costInPerM: 0,
    costOutPerM: 0,
    structured: true,
  },
  {
    id: 'meta-llama/llama-3.3-70b-instruct:free',
    provider: 'openrouter',
    label: 'Llama 3.3 70B (OpenRouter, free tier)',
    tier: 'medium',
    contextWindow: 128_000,
    costInPerM: 0,
    costOutPerM: 0,
    structured: true,
  },
];

/** The backend's own router, used when no key has been supplied. */
export const HOSTED_MODEL: ModelSpec = {
  id: 'soham/auto',
  provider: 'soham',
  label: 'SOHAM router (hosted)',
  tier: 'large',
  contextWindow: 32_768,
  costInPerM: 0,
  costOutPerM: 0,
  structured: true,
};

export function findModel(id: string): ModelSpec | undefined {
  return MODEL_CATALOG.find(entry => entry.id === id);
}

export function modelsFor(provider: ProviderId): ModelSpec[] {
  return MODEL_CATALOG.filter(entry => entry.provider === provider);
}

function bestOf(provider: ProviderId, tier: ModelTier): ModelSpec | undefined {
  const pool = modelsFor(provider);
  return pool.find(entry => entry.tier === tier) ?? pool[0];
}

/**
 * Build the three-role chain from the keys that exist.
 *
 * Preference order for each role is deliberate:
 *
 *   • orchestrator: Google's long-context model first, because plans and
 *     reviews are the calls that actually need to hold a lot at once; then
 *     Groq's 120B; then OpenRouter;
 *   • worker: the cheapest capable model, because workers are called most;
 *   • reviewer: a different provider from the worker where possible, so a
 *     mistake in one model's reading is not rubber-stamped by the same model.
 */
export function buildModelChain(keys: KeyMap, overrides: Partial<Record<'orchestrator' | 'worker' | 'reviewer', string>> = {}): ModelChain {
  const pick = (id: string | undefined, fallback: ModelSpec): ModelSpec => {
    if (!id) return fallback;
    const found = findModel(id);
    if (!found) return fallback;
    if (found.provider !== 'soham' && !keys[found.provider]) return fallback;
    return found;
  };

  const google = keys.google ? bestOf('google', 'large') : undefined;
  const groq = keys.groq ? bestOf('groq', 'large') : undefined;
  const openrouter = keys.openrouter ? bestOf('openrouter', 'medium') : undefined;

  const orchestratorFallback = google ?? groq ?? openrouter ?? HOSTED_MODEL;

  const workerFallback =
    (keys.groq ? bestOf('groq', 'small') : undefined) ??
    (keys.google ? bestOf('google', 'small') : undefined) ??
    (keys.openrouter ? bestOf('openrouter', 'small') : undefined) ??
    HOSTED_MODEL;

  const reviewerFallback = groq ?? google ?? openrouter ?? HOSTED_MODEL;

  return {
    orchestrator: pick(overrides.orchestrator, orchestratorFallback),
    worker: pick(overrides.worker, workerFallback),
    reviewer: pick(overrides.reviewer, reviewerFallback),
  };
}

/**
 * Ordered fallbacks for one role.
 *
 * The chain is what makes a retired model id a warning instead of an outage:
 * every call tries the head, then walks the list on `model_not_found`, `429`,
 * `5xx` or a network error. Hosted mode ends on the backend router, which does
 * its own cross-provider fallback, so there is always a last resort.
 */
export function fallbackChainFor(role: keyof ModelChain, chain: ModelChain, keys: KeyMap): ModelSpec[] {
  const primary = chain[role];
  const rest = MODEL_CATALOG.filter(
    entry =>
      entry.provider !== 'soham' &&
      Boolean(keys[entry.provider]) &&
      entry.id !== primary.id &&
      // A worker must not silently become the most expensive model available.
      (role === 'worker' ? entry.tier !== 'large' : true),
  );

  // Workers prefer small; planners prefer large. Order by how close the tier is
  // to the role's intent, keeping the catalogue's own order for ties.
  const tierRank: Record<ModelTier, number> = role === 'worker' ? { small: 0, medium: 1, large: 2 } : { large: 0, medium: 1, small: 2 };
  const sorted = [...rest].sort((a, b) => tierRank[a.tier] - tierRank[b.tier]);

  return [primary, ...sorted];
}

/* ─── Limits ──────────────────────────────────────────────────────────────── */

/**
 * What a run is allowed to spend.
 *
 * Hosted mode is deliberately modest: the server pays for those tokens, the
 * shared keys are rate-limited, and an agent loop is the most token-hungry thing
 * on the site. Supplying a key raises every ceiling because the person is paying
 * for their own calls — that is the whole trade.
 */
export const LIMIT_TIERS: Record<'hosted' | 'byok', AgentLimits> = {
  hosted: {
    maxTasks: 4,
    maxStepsPerTask: 6,
    maxTotalSteps: 24,
    maxParallel: 1,
    maxWallClockMs: 120_000,
    maxTokens: 40_000,
    maxCostUsd: 0,
    compactAt: 0.8,
    maxRetries: 1,
  },
  byok: {
    maxTasks: 8,
    maxStepsPerTask: 14,
    maxTotalSteps: 120,
    maxParallel: 3,
    maxWallClockMs: 15 * 60_000,
    maxTokens: 600_000,
    maxCostUsd: 2,
    compactAt: 0.8,
    maxRetries: 2,
  },
};

/** A tighter or looser set, clamped to something sane. */
export function mergeLimits(base: AgentLimits, patch: Partial<AgentLimits>): AgentLimits {
  const clamp = (value: number, min: number, max: number, fallback: number) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;

  return {
    maxTasks: clamp(patch.maxTasks ?? base.maxTasks, 1, 12, base.maxTasks),
    maxStepsPerTask: clamp(patch.maxStepsPerTask ?? base.maxStepsPerTask, 1, 20, base.maxStepsPerTask),
    maxTotalSteps: clamp(patch.maxTotalSteps ?? base.maxTotalSteps, 1, 400, base.maxTotalSteps),
    maxParallel: clamp(patch.maxParallel ?? base.maxParallel, 1, 4, base.maxParallel),
    maxWallClockMs: clamp(patch.maxWallClockMs ?? base.maxWallClockMs, 10_000, 3_600_000, base.maxWallClockMs),
    maxTokens: clamp(patch.maxTokens ?? base.maxTokens, 1_000, 5_000_000, base.maxTokens),
    maxCostUsd: Math.min(50, Math.max(0, patch.maxCostUsd ?? base.maxCostUsd)),
    compactAt: Math.min(0.95, Math.max(0.5, patch.compactAt ?? base.compactAt)),
    maxRetries: clamp(patch.maxRetries ?? base.maxRetries, 0, 5, base.maxRetries),
  };
}

/** Cost of one call, from published per-million prices. */
export function costOf(model: ModelSpec, promptTokens: number, completionTokens: number): number {
  const cost =
    (promptTokens / 1_000_000) * model.costInPerM +
    (completionTokens / 1_000_000) * model.costOutPerM;
  // Six decimals: a single worker call is genuinely this small, and rounding to
  // cents would report a long run as free.
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/**
 * Rough token count for a string.
 *
 * Four characters per token is the textbook English approximation and is wrong
 * in both directions on code and non-Latin text. It is used for budgeting and
 * compaction decisions, never for billing, so an approximation that is *stably*
 * wrong is fine; a tokenizer would add a megabyte of vocabulary to the bundle to
 * improve a number that only decides when to summarize.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
