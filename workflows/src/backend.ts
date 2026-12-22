/**
 * The only place this service talks to the outside world.
 *
 * ── Why it calls the backend instead of the providers ───────────────────────
 *
 * The backend already owns the search keys, the model routing and the guarded
 * page reader. Duplicating any of that here would mean a second SSRF guard, a
 * second key store and a second place for a provider change to break — and the
 * second copy is the one that would rot. So this service calls three routes and
 * nothing else:
 *
 *   POST /api/ai/search     ranked sources for a query
 *   POST /api/ai/read-page  readable text of one URL, fetched by the guarded reader
 *   POST /api/agent/model   one prompt in, one completion out
 *
 * ── What that costs ────────────────────────────────────────────────────────
 *
 * Latency (an extra hop) and a shared dependency: if the backend is down, this
 * service can plan nothing. The trade is deliberate — a workflow that cannot read
 * a page because the reader is down should say so, not fall back to an unguarded
 * `fetch` on a URL a search engine handed it.
 */

import { ResearchError, describeError } from './errors';
import type { PageRead, ResearchDeps, SourceHit } from './research/types';

/** Default backend, so a fresh deploy works with one variable set. */
export const DEFAULT_BACKEND_URL = 'https://soham-backend-dwpp.onrender.com';

export interface BackendConfig {
  baseUrl: string;
  /** Shared key the backend uses to meter and authenticate machine callers. */
  apiKey?: string;
  /** Marks the caller as the workflow service; the backend skips the anonymous cap. */
  serviceToken?: string;
  /** Per-request timeout. Render's task timeout is the outer bound. */
  timeouts: { modelMs: number; searchMs: number; readMs: number };
}

export function backendConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  const raw = (env.SOHAM_BACKEND_URL ?? DEFAULT_BACKEND_URL).trim().replace(/\/+$/, '');

  if (!/^https?:\/\//i.test(raw)) {
    throw new ResearchError('BAD_REQUEST', `SOHAM_BACKEND_URL must be an absolute http(s) URL; got "${raw}".`);
  }

  return {
    baseUrl: raw,
    ...(env.SOHAM_API_KEY ? { apiKey: env.SOHAM_API_KEY } : {}),
    ...(env.WORKFLOW_SERVICE_TOKEN ? { serviceToken: env.WORKFLOW_SERVICE_TOKEN } : {}),
    timeouts: {
      modelMs: numberFromEnv(env.RESEARCH_MODEL_TIMEOUT_MS, 120_000),
      searchMs: numberFromEnv(env.RESEARCH_SEARCH_TIMEOUT_MS, 45_000),
      readMs: numberFromEnv(env.RESEARCH_READ_TIMEOUT_MS, 60_000),
    },
  };
}

function numberFromEnv(value: string | undefined, fallback: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 1_000 ? Math.floor(numeric) : fallback;
}

/* ─── One HTTP call, with errors that name their cause ───────────────────── */

interface CallOptions {
  path: string;
  body: unknown;
  timeoutMs: number;
  label: string;
}

async function callBackend<T>(
  config: BackendConfig,
  options: CallOptions,
  fetchImpl: typeof fetch,
): Promise<T> {
  const url = `${config.baseUrl}${options.path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'soham-research-workflow/1.0',
        'x-request-id': `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
        ...(config.serviceToken ? { 'x-workflow-token': config.serviceToken } : {}),
      },
      body: JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const aborted = error instanceof Error && error.name === 'AbortError';
    throw new ResearchError(
      'BACKEND_UNAVAILABLE',
      aborted
        ? `${options.label} timed out after ${options.timeoutMs}ms (${url}).`
        : `${options.label} could not reach the backend at ${url}: ${describeError(error)}`,
      { retryable: true, cause: error },
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  const payload = parseJson<Record<string, unknown>>(text);

  if (!response.ok) {
    // 4xx is this service's fault and a retry will not fix it; 5xx and 429 are
    // the backend being unwell, and Render's task retry is the right answer.
    const retryable = response.status >= 500 || response.status === 429 || response.status === 408;
    throw new ResearchError(
      retryable ? 'BACKEND_UNAVAILABLE' : 'BACKEND_REJECTED',
      `${options.label} failed: HTTP ${response.status}${payload?.error ? ` ${String(payload.error)}` : ''}${
        payload?.message ? ` — ${String(payload.message)}` : ''
      }`,
      { retryable, details: { status: response.status, path: options.path } },
    );
  }

  if (!payload) {
    throw new ResearchError('BACKEND_UNAVAILABLE', `${options.label} returned a non-JSON body (HTTP ${response.status}).`, {
      retryable: true,
    });
  }

  if (payload.success === false) {
    throw new ResearchError(
      'BACKEND_REJECTED',
      `${options.label} refused the request: ${String(payload.error ?? 'UNKNOWN')}${payload.message ? ` — ${String(payload.message)}` : ''}`,
      { details: { error: payload.error } },
    );
  }

  return payload as T;
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/* ─── The three capabilities, as `ResearchDeps` ──────────────────────────── */

interface ModelResponse {
  text?: string;
  modelUsed?: string;
}

interface SearchResponse {
  sources?: Array<{ title?: string; url?: string; snippet?: string; source?: string }>;
}

interface ReadResponse {
  url?: string;
  title?: string;
  text?: string;
  via?: string;
  error?: string;
}

export interface DepsOptions {
  /** Progress lines; defaults to stderr so the Render log shows the run's shape. */
  log?(event: string, data?: Record<string, unknown>): void;
  /** Injected for tests; the real ones are `fetch` and `Date`. */
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * Build the dependency bundle from configuration.
 *
 * `fetchImpl` and `now` exist so a test can drive the client without a network
 * or a clock — the phases are easy to fake, and the client that would otherwise
 * be the untested part is exactly where an endpoint rename breaks production.
 */
export function createDeps(config: BackendConfig, options: DepsOptions = {}): ResearchDeps {
  const log = options.log ?? defaultLog;
  const now = options.now ?? (() => new Date());
  // Captured once so a test can swap in a stub without patching the global.
  const doFetch: typeof fetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  return {
    now,

    async model(prompt, opts = {}) {
      const body = {
        prompt,
        ...(opts.system ? { system: opts.system } : {}),
        ...(opts.maxTokens ? { maxTokens: opts.maxTokens } : {}),
        ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      };

      const response = await callBackend<ModelResponse>(config, {
        path: '/api/agent/model',
        body,
        timeoutMs: config.timeouts.modelMs,
        label: 'model call',
      }, doFetch);

      const text = typeof response.text === 'string' ? response.text : '';
      if (!text.trim()) {
        throw new ResearchError('MODEL_FAILED', 'The model returned an empty completion.', { retryable: true });
      }

      return { text, ...(response.modelUsed ? { modelUsed: response.modelUsed } : {}) };
    },

    async search(query, limit) {
      const response = await callBackend<SearchResponse>(config, {
        path: '/api/ai/search',
        // `sourcesOnly` skips the backend's synthesis step: this service writes
        // its own report and does not need a second, uncitable answer.
        body: { query, maxResults: limit, sourcesOnly: true },
        timeoutMs: config.timeouts.searchMs,
        label: `search "${query.slice(0, 60)}"`,
      }, doFetch);

      const sources = Array.isArray(response.sources) ? response.sources : [];
      const hits: SourceHit[] = [];

      for (const source of sources) {
        if (!source?.url || !/^https?:\/\//i.test(source.url)) continue;
        hits.push({
          url: source.url,
          title: (source.title ?? source.url).slice(0, 300),
          ...(source.snippet ? { snippet: source.snippet.slice(0, 600) } : {}),
          ...(source.source ? { provider: source.source } : {}),
        });
      }

      return hits;
    },

    async readPage(url) {
      const response = await callBackend<ReadResponse>(config, {
        path: '/api/ai/read-page',
        body: { url },
        timeoutMs: config.timeouts.readMs,
        label: `read ${url.slice(0, 80)}`,
      }, doFetch);

      const text = typeof response.text === 'string' ? response.text : '';
      const page: PageRead = {
        url: response.url ?? url,
        text,
        ...(response.title ? { title: response.title } : {}),
        ...(response.via ? { via: response.via } : {}),
        ...(response.error || !text ? { error: response.error ?? 'the reader returned no text' } : {}),
      };

      return page;
    },
  };
}

function defaultLog(event: string, data?: Record<string, unknown>): void {
  // stdout, one line, structured enough to grep in the Render log and short
  // enough that a 40-step run stays readable.
  const payload = data ? ` ${JSON.stringify(data)}` : '';
  process.stdout.write(`[research] ${event}${payload}\n`);
}
