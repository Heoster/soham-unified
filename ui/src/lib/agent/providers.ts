/**
 * Provider transports — the only file that knows how each vendor wants a request.
 *
 * ── Direct, not proxied ────────────────────────────────────────────────────
 *
 * When the person supplies a key, the call goes straight from their browser to
 * the provider. Nothing about that request touches SOHAM's backend: no key, no
 * prompt, no trace. That is the honest version of "bring your own key" — the
 * alternative, routing it through our server, would mean we hold a credential
 * that was never ours and see prompts the person thought were private, in
 * exchange for saving a CORS header.
 *
 * Without a key, calls go to `/api/soham/agent/model`, which uses the server's
 * own providers. Same interface, same trace, smaller limits.
 *
 * ── Streaming, and why it is per-provider ──────────────────────────────────
 *
 * Server-sent events are almost-but-not-quite the same everywhere: Groq and
 * OpenRouter speak OpenAI's `data: {choices:[{delta:{content}}]}`; Google speaks
 * `data: {candidates:[{content:{parts:[{text}]}}]}`. One reader with two
 * extractors is simpler than two readers, and it means a provider that adds a
 * field does not break the other two.
 */

import type { ChatMessage, ModelCallInput, ModelCallOutput, ModelCaller, ModelSpec, ProviderId } from './types';
import { costOf, estimateTokens, HOSTED_MODEL, type KeyMap } from './models';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly modelMissing = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** A failure that means "try the next model", not "the request was wrong". */
export function isRetryable(error: unknown): boolean {
  if (error instanceof ProviderError) return error.retryable || error.modelMissing;
  // A network error or an abort of the connection is worth one more model.
  return error instanceof TypeError || (error instanceof Error && /fetch|network/i.test(error.message));
}

/* ─── Endpoints ───────────────────────────────────────────────────────────── */

const OPENAI_COMPATIBLE: Partial<Record<ProviderId, { base: string; extraHeaders?: Record<string, string> }>> = {
  groq: { base: 'https://api.groq.com/openai/v1' },
  openrouter: {
    base: 'https://openrouter.ai/api/v1',
    extraHeaders: {
      // OpenRouter attributes traffic by these two headers. They are optional,
      // but a deployment that omits them shows up as unattributed in their
      // dashboard, which makes their rate-limit conversations harder.
      'HTTP-Referer': 'https://soham-ai.vercel.app',
      'X-Title': 'SOHAM Agent',
    },
  },
};

const GOOGLE_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/* ─── Request builders (pure, so they can be tested) ──────────────────────── */

export function openAiBody(model: ModelSpec, input: ModelCallInput, stream: boolean): Record<string, unknown> {
  return {
    model: model.id,
    messages: [
      { role: 'system', content: input.system },
      ...input.messages.map(message => ({ role: message.role, content: message.content })),
    ],
    temperature: input.temperature ?? 0.3,
    max_tokens: input.maxTokens ?? 2_048,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  };
}

export function googleBody(input: ModelCallInput): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: input.system }] },
    contents: input.messages.map(message => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    })),
    generationConfig: {
      temperature: input.temperature ?? 0.3,
      maxOutputTokens: input.maxTokens ?? 2_048,
    },
  };
}

/** Pull one text delta out of a provider's SSE frame. */
export function deltaFromFrame(provider: ProviderId, payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const data = payload as Record<string, unknown>;

  if (provider === 'google') {
    const candidates = data.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined;
    const parts = candidates?.[0]?.content?.parts ?? [];
    return parts.map(part => part.text ?? '').join('');
  }

  const choices = data.choices as Array<{ delta?: { content?: string } }> | undefined;
  return choices?.[0]?.delta?.content ?? '';
}

/** Token counts, from the provider when it says, from a length estimate otherwise. */
function usageFor(model: ModelSpec, promptText: string, completionText: string, reported?: { prompt?: number; completion?: number }) {
  const promptTokens = reported?.prompt && reported.prompt > 0 ? reported.prompt : estimateTokens(promptText);
  const completionTokens = reported?.completion && reported.completion > 0 ? reported.completion : estimateTokens(completionText);
  return {
    promptTokens,
    completionTokens,
    costUsd: costOf(model, promptTokens, completionTokens),
  };
}

/* ─── SSE reading ─────────────────────────────────────────────────────────── */

/**
 * Read an SSE body to completion, calling `onDelta` per frame.
 *
 * Deliberately tolerant: a malformed frame is skipped rather than fatal, because
 * one bad chunk from a provider should not cost the whole step. The accumulated
 * text at the end is the source of truth — the deltas are for the trace.
 */
async function readSse(
  body: ReadableStream<Uint8Array>,
  provider: ProviderId,
  onDelta: ((text: string) => void) | undefined,
  onUsage?: (usage: { prompt?: number; completion?: number }) => void,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const line = frame
          .split('\n')
          .find(candidate => candidate.startsWith('data:'));
        if (!line) continue;

        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;

        let payload: unknown;
        try {
          payload = JSON.parse(raw);
        } catch {
          continue;
        }

        const usage = (payload as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage;
        if (usage && onUsage) onUsage({ prompt: usage.prompt_tokens, completion: usage.completion_tokens });

        const metadata = (payload as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }).usageMetadata;
        if (metadata && onUsage) onUsage({ prompt: metadata.promptTokenCount, completion: metadata.candidatesTokenCount });

        const delta = deltaFromFrame(provider, payload);
        if (delta) {
          text += delta;
          onDelta?.(delta);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return text;
}

/* ─── One call ────────────────────────────────────────────────────────────── */

async function callOpenAiCompatible(provider: ProviderId, key: string, input: ModelCallInput): Promise<ModelCallOutput> {
  const endpoint = OPENAI_COMPATIBLE[provider];
  if (!endpoint) throw new ProviderError(`Unknown provider ${provider}`, 400, false);

  const startedAt = Date.now();
  const streaming = Boolean(input.onDelta);

  const response = await fetch(`${endpoint.base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      ...(endpoint.extraHeaders ?? {}),
    },
    body: JSON.stringify(openAiBody(input.model, input, streaming)),
    signal: input.signal,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const missing = response.status === 404 || /model_not_found|does not exist|decommissioned/i.test(detail);
    throw new ProviderError(
      `${provider} ${response.status}: ${detail.slice(0, 300) || response.statusText}`,
      response.status,
      response.status === 429 || response.status >= 500,
      missing,
    );
  }

  const reported: { prompt?: number; completion?: number } = {};
  let text = '';

  if (streaming && response.body) {
    text = await readSse(response.body, provider, input.onDelta, usage => {
      reported.prompt = usage.prompt ?? reported.prompt;
      reported.completion = usage.completion ?? reported.completion;
    });
  } else {
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    text = data.choices?.[0]?.message?.content ?? '';
    reported.prompt = data.usage?.prompt_tokens;
    reported.completion = data.usage?.completion_tokens;
  }

  const promptText = input.system + input.messages.map(message => message.content).join('\n');
  return {
    text,
    model: input.model.id,
    provider,
    usage: usageFor(input.model, promptText, text, reported),
    elapsedMs: Date.now() - startedAt,
  };
}

async function callGoogle(key: string, input: ModelCallInput): Promise<ModelCallOutput> {
  const startedAt = Date.now();
  const streaming = Boolean(input.onDelta);
  const method = streaming ? 'streamGenerateContent' : 'generateContent';
  const query = streaming ? `?alt=sse&key=${encodeURIComponent(key)}` : `?key=${encodeURIComponent(key)}`;

  const response = await fetch(`${GOOGLE_BASE}/models/${encodeURIComponent(input.model.id)}:${method}${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(googleBody(input)),
    signal: input.signal,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const missing = response.status === 404;
    throw new ProviderError(
      `google ${response.status}: ${detail.slice(0, 300) || response.statusText}`,
      response.status,
      response.status === 429 || response.status >= 500,
      missing,
    );
  }

  const reported: { prompt?: number; completion?: number } = {};
  let text = '';

  if (streaming && response.body) {
    text = await readSse(response.body, 'google', input.onDelta, usage => {
      reported.prompt = usage.prompt ?? reported.prompt;
      reported.completion = usage.completion ?? reported.completion;
    });
  } else {
    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    text = (data.candidates?.[0]?.content?.parts ?? []).map(part => part.text ?? '').join('');
    reported.prompt = data.usageMetadata?.promptTokenCount;
    reported.completion = data.usageMetadata?.candidatesTokenCount;
  }

  const promptText = input.system + input.messages.map(message => message.content).join('\n');
  return {
    text,
    model: input.model.id,
    provider: 'google',
    usage: usageFor(input.model, promptText, text, reported),
    elapsedMs: Date.now() - startedAt,
  };
}

async function callBackend(input: ModelCallInput): Promise<ModelCallOutput> {
  const startedAt = Date.now();
  const response = await fetch('/api/soham/agent/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system: input.system,
      prompt: input.messages.filter(message => message.role === 'user').map(message => message.content).join('\n\n'),
      history: input.messages.map(message => ({ role: message.role, content: message.content })),
      temperature: input.temperature,
      maxTokens: input.maxTokens,
    }),
    signal: input.signal,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new ProviderError(
      `hosted ${response.status}: ${detail.slice(0, 300) || response.statusText}`,
      response.status,
      response.status === 429 || response.status >= 500,
    );
  }

  const data = (await response.json()) as {
    text?: string;
    modelUsed?: string;
    usage?: { promptTokens?: number; completionTokens?: number };
  };

  const text = data.text ?? '';
  // The backend has no token stream here, so the delta is the whole answer. The
  // trace still updates per step, and the UI marks it as "completed at once"
  // rather than pretending to type it out.
  input.onDelta?.(text);

  const promptText = input.system + input.messages.map(message => message.content).join('\n');
  return {
    text,
    model: data.modelUsed ?? HOSTED_MODEL.id,
    provider: 'soham',
    usage: usageFor(HOSTED_MODEL, promptText, text, {
      prompt: data.usage?.promptTokens,
      completion: data.usage?.completionTokens,
    }),
    elapsedMs: Date.now() - startedAt,
  };
}

/* ─── The caller the harness receives ─────────────────────────────────────── */

export interface CallerOptions {
  keys: KeyMap;
  /** Ordered candidates for a given model — the retry ladder. */
  fallbackFor?: (model: ModelSpec) => ModelSpec[];
  /** How many candidates to try before giving up. */
  maxAttempts?: number;
  /** Notified when a model is skipped, so the trace can say why. */
  onFallback?: (from: ModelSpec, to: ModelSpec | null, error: unknown) => void;
}

/**
 * Build the function the harness calls for every model interaction.
 *
 * The ladder is the point: free-tier keys 429, model ids get retired, providers
 * have bad minutes. None of that should end a run — it should end *one attempt*,
 * be visible in the trace, and move on.
 */
export function createModelCaller(options: CallerOptions): ModelCaller {
  const { keys, fallbackFor, maxAttempts = 3, onFallback } = options;

  return async (input: ModelCallInput): Promise<ModelCallOutput> => {
    const candidates = [input.model, ...(fallbackFor?.(input.model) ?? []).filter(model => model.id !== input.model.id)];
    let lastError: unknown;

    for (let index = 0; index < Math.min(maxAttempts, candidates.length); index += 1) {
      const model = candidates[index];
      try {
        if (model.provider === 'soham') return await callBackend({ ...input, model });

        const key = keys[model.provider];
        if (!key) throw new ProviderError(`No key for ${model.provider}`, 401, false);

        const output =
          model.provider === 'google'
            ? await callGoogle(key, { ...input, model })
            : await callOpenAiCompatible(model.provider, key, { ...input, model });

        if (index > 0) onFallback?.(input.model, model, lastError);
        return output;
      } catch (error) {
        lastError = error;
        const hasNext = index + 1 < Math.min(maxAttempts, candidates.length);
        if (!isRetryable(error) || !hasNext) {
          onFallback?.(model, null, error);
          throw error;
        }
        onFallback?.(model, candidates[index + 1] ?? null, error);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('No model could answer');
  };
}

/* ─── Discovery ───────────────────────────────────────────────────────────── */

export interface DiscoveredModel {
  id: string;
  label: string;
  /** Present when the provider reports it; helps the picker sort sensibly. */
  contextWindow?: number;
}

/**
 * Ask a provider what it currently serves.
 *
 * This is the antidote to stale ids: the picker shows the live catalogue, so a
 * retired model disappears from the menu the day it is retired instead of the day
 * someone reads a 404.
 */
export async function listProviderModels(provider: ProviderId, key: string, signal?: AbortSignal): Promise<DiscoveredModel[]> {
  if (provider === 'soham') {
    try {
      const response = await fetch('/api/soham/agent/model', { signal });
      if (!response.ok) return [];
      const data = (await response.json()) as { models?: Array<{ id?: string; label?: string }> };
      return (data.models ?? [])
        .filter(entry => typeof entry.id === 'string')
        .map(entry => ({ id: String(entry.id), label: entry.label ?? String(entry.id) }));
    } catch {
      return [];
    }
  }

  const endpoint = OPENAI_COMPATIBLE[provider];

  const url =
    provider === 'google'
      ? `${GOOGLE_BASE}/models?key=${encodeURIComponent(key)}&pageSize=100`
      : `${endpoint?.base}/models`;

  const response = await fetch(url, {
    headers: provider === 'google' ? {} : { Authorization: `Bearer ${key}` },
    signal,
  });

  if (!response.ok) throw new ProviderError(`${provider} /models responded ${response.status}`, response.status, false);

  const data = (await response.json()) as {
    data?: Array<{ id?: string; name?: string; context_length?: number; context_window?: number }>;
    models?: Array<{ name?: string; displayName?: string; inputTokenLimit?: number }>;
  };

  if (provider === 'google') {
    return (data.models ?? [])
      .map(entry => ({
        id: String(entry.name ?? '').replace(/^models\//, ''),
        label: entry.displayName ?? String(entry.name ?? ''),
        contextWindow: entry.inputTokenLimit,
      }))
      .filter(entry => entry.id);
  }

  return (data.data ?? [])
    .map(entry => ({
      id: String(entry.id ?? ''),
      label: String(entry.id ?? ''),
      contextWindow: entry.context_length ?? entry.context_window,
    }))
    .filter(entry => entry.id);
}
