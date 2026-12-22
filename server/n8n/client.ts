/**
 * Talking to n8n over HTTPS, from the server, when the server needs it.
 *
 * ── The shape of this file ──────────────────────────────────────────────────
 *
 * n8n runs as **its own Render service on its own hostname**, and it serves itself
 * under `/workflow` (`N8N_PATH=/workflow/` on that service). Nothing is proxied:
 * this backend does not forward browser traffic to it, does not share a host with
 * it, and cannot go down because of it.
 *
 * What the backend does instead is call it — the n8n REST API for a workflow's
 * metadata, or a production webhook to start one — and only when something asks it
 * to. That is what this module is: a small, testable client, so that direction of
 * traffic is explicit rather than imagined.
 *
 * ── The two paths, and why the difference matters ───────────────────────────
 *
 *   production webhook   POST {base}/webhook/{path}    ← the usual way to start work
 *   REST API             GET  {base}/api/v1/workflows  ← needs X-N8N-API-KEY
 *
 * `base` already contains n8n's own prefix (`https://host/workflow`), so one
 * request reaches n8n directly with no rewriting anywhere in the middle.
 *
 * ── Configuration is a fact, not an outage ──────────────────────────────────
 *
 * With no `N8N_BASE_URL` this deployment simply has no n8n, and the routes say so
 * with `503 N8N_NOT_CONFIGURED` naming the variable. That is deliberately different
 * from "n8n is set but down", which is `502 N8N_UNREACHABLE`.
 */

import { logger } from '../utils/logger';

/* ─── Configuration ──────────────────────────────────────────────────────── */

export interface N8nConfig {
  /** n8n's origin *including its own path prefix*, no trailing slash. */
  baseUrl: string;
  /** For the REST API (`X-N8N-API-KEY`). Optional: webhooks need it only if used. */
  apiKey?: string;
  /** Sent as `x-webhook-secret` — the value the webhook node's Header Auth expects. */
  webhookSecret?: string;
}

export class N8nError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'N8nError';
  }
}

/**
 * Read the environment, or `null` when n8n is not configured.
 *
 * The URL is normalised once, here: trailing slash off, so every caller can join
 * paths with a plain `/`. A base URL that is not http(s) is a configuration error
 * rather than a request that fails obscurely later, so it throws with the variable
 * named.
 */
export function n8nConfig(env: NodeJS.ProcessEnv = process.env): N8nConfig | null {
  const raw = (env.N8N_BASE_URL ?? '').trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new N8nError(
      'N8N_MISCONFIGURED',
      `N8N_BASE_URL is not a valid URL: ${raw}`,
      500,
      { variable: 'N8N_BASE_URL' },
    );
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new N8nError(
      'N8N_MISCONFIGURED',
      `N8N_BASE_URL must be http or https, not ${url.protocol}`,
      500,
      { variable: 'N8N_BASE_URL' },
    );
  }

  const path = url.pathname.replace(/\/+$/, '');
  return {
    baseUrl: `${url.origin}${path}`,
    apiKey: (env.N8N_API_KEY ?? '').trim() || undefined,
    webhookSecret: (env.N8N_WEBHOOK_SECRET ?? '').trim() || undefined,
  };
}

/** What a client may safely be told about the configuration. Never the secrets. */
export function n8nCapability(config: N8nConfig | null) {
  if (!config) {
    return {
      configured: false as const,
      reason: 'N8N_BASE_URL is not set on this deployment.',
      variable: 'N8N_BASE_URL',
    };
  }
  const url = new URL(config.baseUrl);
  return {
    configured: true as const,
    // The host and the prefix, because a caller debugging "is it even pointed at the
    // right place" needs both, and neither is a credential.
    host: url.origin,
    prefix: url.pathname === '' ? '/' : url.pathname,
    apiKeySet: Boolean(config.apiKey),
    webhookSecretSet: Boolean(config.webhookSecret),
  };
}

/* ─── Requests ───────────────────────────────────────────────────────────── */

export interface N8nRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path relative to the base, e.g. `webhook/nightly-digest`. No leading slash needed. */
  path: string;
  body?: unknown;
  /** Send `X-N8N-API-KEY`. Only meaningful for `/api/v1/*`. */
  useApiKey?: boolean;
  /** Override the default 15s. Webhooks that start real work deserve longer. */
  timeoutMs?: number;
  /** Injected in tests; the global `fetch` otherwise. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * One request to n8n, with every failure turned into an `N8nError` that names what
 * went wrong and where.
 */
export async function n8nRequest(
  config: N8nConfig,
  options: N8nRequestOptions,
): Promise<{ status: number; body: unknown }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${config.baseUrl}/${options.path.replace(/^\/+/, '')}`;

  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.useApiKey) {
    if (!config.apiKey) {
      throw new N8nError('N8N_API_KEY_MISSING', 'This call needs the n8n REST API key, and N8N_API_KEY is not set.', 503);
    }
    headers['x-n8n-api-key'] = config.apiKey;
  }
  if (config.webhookSecret && options.path.startsWith('webhook/')) {
    headers['x-webhook-secret'] = config.webhookSecret;
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    /*
     * A free Render service spins down when idle and takes about a minute to wake,
     * so a timeout here is usually "cold, try again", not "broken". Say so in the
     * message rather than making the operator guess.
     */
    const cause = error instanceof Error ? error.message : String(error);
    logger.warn('n8n request failed', { url, error: cause });
    throw new N8nError(
      'N8N_UNREACHABLE',
      `n8n did not answer at ${config.baseUrl} within ${timeoutMs}ms (${cause}). If this service is on a free plan it may be waking up; retry once.`,
      502,
      { url, timeoutMs },
    );
  }

  const text = await response.text();
  let body: unknown = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // n8n's editor routes answer HTML; a non-JSON body is not an error by itself.
    }
  }

  if (response.status === 401 || response.status === 403) {
    throw new N8nError(
      'N8N_UNAUTHORIZED',
      `n8n rejected the credential for ${url}. Check N8N_API_KEY / N8N_WEBHOOK_SECRET against the workflow's own auth.`,
      502,
      { url, upstreamStatus: response.status },
    );
  }

  if (response.status === 404) {
    throw new N8nError(
      'N8N_NOT_FOUND',
      `n8n has no ${options.path} at ${config.baseUrl}. A webhook only exists once its workflow is active.`,
      502,
      { url, upstreamStatus: response.status },
    );
  }

  if (!response.ok) {
    throw new N8nError('N8N_REQUEST_FAILED', `n8n answered ${response.status} for ${url}.`, 502, {
      url,
      upstreamStatus: response.status,
    });
  }

  return { status: response.status, body };
}

/**
 * Start a workflow through its production webhook.
 *
 * The path is the last segment of the webhook URL n8n shows in the node: for
 * `https://host/workflow/webhook/nightly-digest` it is `nightly-digest`.
 */
export async function triggerN8nWebhook(
  config: N8nConfig,
  webhookPath: string,
  payload: unknown,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ status: number; body: unknown }> {
  return n8nRequest(config, {
    method: 'POST',
    path: `webhook/${webhookPath}`,
    body: payload,
    // Starting a workflow is quick to accept and can be slow to answer; give it
    // longer than a metadata read.
    timeoutMs: options.timeoutMs ?? 30_000,
    fetchImpl: options.fetchImpl,
  });
}

/** List the workflows n8n knows about — the cheapest "is the connection real" probe. */
export async function listN8nWorkflows(
  config: N8nConfig,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ active: Array<{ id: string; name: string }>; total: number }> {
  const { body } = await n8nRequest(config, {
    path: 'api/v1/workflows',
    useApiKey: true,
    fetchImpl: options.fetchImpl,
  });

  const data = (body as { data?: unknown } | null)?.data;
  const workflows: Array<Record<string, unknown>> = Array.isArray(data)
    ? (data.filter(item => item && typeof item === 'object') as Array<Record<string, unknown>>)
    : [];

  return {
    total: workflows.length,
    active: workflows
      .filter(workflow => workflow.active === true)
      .map(workflow => ({ id: String(workflow.id ?? ''), name: String(workflow.name ?? '') })),
  };
}
