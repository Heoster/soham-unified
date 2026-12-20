/**
 * Browser-side backend health probe.
 *
 * Every page load asks the backend how it is and prints the answer to the
 * console — the same information `/api/health` gives curl, without anyone
 * having to open DevTools, guess a URL, or paste a key.
 *
 * Three rules it keeps:
 *
 *   • it goes through the same-origin proxy (`/api/soham/health`) like every
 *     other call, so the backend URL and `SOHAM_API_KEY` stay on the server;
 *   • it prints a *summary* it has picked field by field, never the raw
 *     payload — the backend's report contains the deployment map (provider
 *     names, env-var names, the endpoint catalogue) and the console is not the
 *     place for that;
 *   • it never throws into the page. A backend that is asleep is a warning in
 *     the console, not an error boundary.
 */

/** Path on our proxy. It maps to the backend's `/api/health`. */
export const HEALTH_PROXY_PATH = '/health';
/** The backend builds this report from live provider checks; it is not instant. */
export const HEALTH_TIMEOUT_MS = 8_000;
/** Guards against double-mounts, fast reloads and React StrictMode. */
export const MIN_PROBE_GAP_MS = 5_000;

export type HealthLevel = 'ok' | 'degraded' | 'down' | 'unknown';

export interface HealthService {
  category: string;
  name: string;
  status: HealthLevel;
}

export interface ServerHealthSummary {
  /** The HTTP call itself succeeded (2xx). Says nothing about provider health. */
  reachable: boolean;
  /** The backend's own verdict: `ok`, `degraded`, `down`. */
  level: HealthLevel;
  httpStatus: number;
  latencyMs: number;
  server?: string;
  version?: string;
  environment?: string;
  uptime?: string;
  memoryMB?: number;
  models?: {total: number; available: number};
  providers?: {total: number; ok: number; degraded: number; down: number};
  /**
   * Whether the backend can check a user token at all.
   *
   * This is the one dependency whose failure is invisible: chat keeps working
   * and quietly forgets who you are. Printing it on every page load is how a
   * five-day outage becomes a five-minute fix.
   */
  identity?: {provider: string; ready: boolean; mismatch: boolean; problem?: string};
  services: HealthService[];
  checkedAt: string;
  /** Why the probe failed, when it did. Never contains a key or a URL with one. */
  error?: string;
  /** The proxy answered 500 `PROXY_NOT_CONFIGURED`: no backend is wired up. */
  notConfigured?: boolean;
}

/** What the probe is allowed to say about the raw payload's `status`. */
const LEVELS: readonly HealthLevel[] = ['ok', 'degraded', 'down'];

/** The groups in the backend report that describe a service by name. */
const SERVICE_GROUPS = ['providers', 'search', 'memory', 'image', 'voice'] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function level(value: unknown, fallback: HealthLevel = 'unknown'): HealthLevel {
  return typeof value === 'string' && (LEVELS as readonly string[]).includes(value)
    ? (value as HealthLevel)
    : fallback;
}

/**
 * Flatten `{providers: {groq: {status}}, search: {jina: {status}}, …}` into a
 * list of `{category, name, status}`.
 *
 * Only the name and the status survive: descriptions, `keyEnvVar` and
 * `docsUrl` are deliberately dropped, because the console output is shared in
 * screenshots and bug reports.
 */
export function collectServices(payload: Record<string, unknown>): HealthService[] {
  const services: HealthService[] = [];
  for (const category of SERVICE_GROUPS) {
    const group = record(payload[category]);
    if (!group) continue;
    for (const [name, entry] of Object.entries(group)) {
      services.push({category, name, status: level(record(entry)?.status)});
    }
  }
  return services;
}

/**
 * The backend's `identity` block, reduced to what a browser is allowed to say.
 *
 * No project id and no hint text: this is console output that ends up in
 * screenshots. `ready` and `mismatch` are the two facts a person can act on.
 */
function identitySummary(body: Record<string, unknown>): ServerHealthSummary['identity'] {
  const identity = record(body.identity);
  if (!identity) return undefined;
  const provider = text(identity.provider);
  const ready = typeof identity.ready === 'boolean' ? identity.ready : undefined;
  if (!provider || ready === undefined) return undefined;
  return {
    provider,
    ready,
    mismatch: identity.mismatch === true,
    problem: text(identity.problem),
  };
}

/**
 * Turn the backend's payload (or a failure) into the summary we print.
 *
 * Pure on purpose: the shape of the backend report is the part that changes,
 * so it is the part that is unit-tested.
 */
export function summarizeHealthPayload(
  payload: unknown,
  httpStatus: number,
  latencyMs: number,
): ServerHealthSummary {
  const checkedAt = new Date().toISOString();
  const body = record(payload);
  const reachable = httpStatus >= 200 && httpStatus < 300;

  const errorCode = text(body?.error) ?? text(body?.code);
  const errorMessage = text(body?.message);
  const failure =
    !reachable || !body
      ? [errorCode, errorMessage].filter(Boolean).join(': ') || `HTTP ${httpStatus}`
      : undefined;

  if (!body || !reachable) {
    return {
      reachable: false,
      level: 'down',
      httpStatus,
      latencyMs,
      services: [],
      checkedAt,
      ...(failure ? {error: failure} : {}),
      ...(errorCode === 'PROXY_NOT_CONFIGURED' ? {notConfigured: true} : {}),
    };
  }

  const system = record(body.system);
  const summary = record(body.summary);
  const models = record(body.models);
  const identity = identitySummary(body);

  return {
    reachable: true,
    // A reply with no `status` is not a health report; treat it as unknown
    // rather than optimistically calling it ok.
    level: level(body.status),
    httpStatus,
    latencyMs,
    server: text(body.server),
    version: text(body.version),
    environment: text(system?.environment),
    uptime: text(system?.uptimeHuman),
    memoryMB: count(system?.memoryMB),
    ...(count(models?.total) !== undefined || count(models?.available) !== undefined
      ? {models: {total: count(models?.total) ?? 0, available: count(models?.available) ?? 0}}
      : {}),
    ...(count(summary?.totalProviders) !== undefined
      ? {
          providers: {
            total: count(summary?.totalProviders) ?? 0,
            ok: count(summary?.ok) ?? 0,
            degraded: count(summary?.degraded) ?? 0,
            down: count(summary?.down) ?? 0,
          },
        }
      : {}),
    services: collectServices(body),
    ...(identity ? {identity} : {}),
    checkedAt,
  };
}

/** One line that fits in a collapsed console entry. */
export function describeHealth(summary: ServerHealthSummary): string {
  if (!summary.reachable) {
    if (summary.notConfigured) return 'backend not configured — the proxy has no SOHAM_SERVER_URL / SOHAM_API_KEY';
    return `unreachable — ${summary.error ?? 'no response'}`;
  }

  const parts: string[] = [];
  const name = [summary.server, summary.version].filter(Boolean).join(' ');
  if (name) parts.push(name);
  if (summary.environment) parts.push(summary.environment);
  if (summary.uptime) parts.push(`up ${summary.uptime}`);
  if (summary.models) parts.push(`${summary.models.available}/${summary.models.total} models`);
  if (summary.providers) {
    parts.push(
      `${summary.providers.ok} ok · ${summary.providers.degraded} degraded · ${summary.providers.down} down`,
    );
  }
  if (summary.identity) {
    parts.push(
      summary.identity.ready && !summary.identity.mismatch
        ? `identity via ${summary.identity.provider}`
        : `identity BROKEN (${summary.identity.provider})`,
    );
  }
  parts.push(`${summary.latencyMs} ms`);
  return parts.join(' · ');
}

/* ── The browser half ──────────────────────────────────────────────────────── */

export interface HealthResponse {
  status: number;
  body: unknown;
}

/**
 * How the probe reaches the backend. Injectable so the summariser can be tested
 * without Firebase, a proxy or a network.
 */
export type HealthFetcher = (path: string, init: RequestInit) => Promise<HealthResponse>;

/**
 * The real transport: `sohamFetch`, which is same-origin and attaches the user
 * token only when there is one. Health needs no identity, so it is explicitly
 * anonymous.
 *
 * `sohamFetch` throws on non-2xx and carries the status and error code on the
 * error — that is the code the console needs when the proxy is misconfigured,
 * so it is turned back into a response here instead of being lost.
 */
export async function proxyHealthFetcher(path: string, init: RequestInit): Promise<HealthResponse> {
  const {sohamFetch, SohamApiError} = await import('./soham-fetch');
  try {
    const response = await sohamFetch(path, init, {requireUser: false});
    const body: unknown = await response.json().catch(() => undefined);
    return {status: response.status, body};
  } catch (error) {
    if (error instanceof SohamApiError) {
      return {status: error.status, body: {error: error.code, message: error.message}};
    }
    throw error;
  }
}

/** Ask the backend how it is. Resolves even when the answer is "no answer". */
export async function probeServerHealth(fetcher: HealthFetcher = proxyHealthFetcher): Promise<ServerHealthSummary> {
  const startedAt = Date.now();
  try {
    const response = await fetcher(HEALTH_PROXY_PATH, {
      method: 'GET',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return summarizeHealthPayload(response.body, response.status, Date.now() - startedAt);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    return {
      reachable: false,
      level: 'down',
      httpStatus: 0,
      latencyMs: Date.now() - startedAt,
      services: [],
      checkedAt: new Date().toISOString(),
      error: error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : reason,
    };
  }
}

const LEVEL_STYLE: Record<HealthLevel, string> = {
  ok: 'background:#16a34a;color:#fff;padding:1px 6px;border-radius:3px;font-weight:600',
  degraded: 'background:#d97706;color:#fff;padding:1px 6px;border-radius:3px;font-weight:600',
  down: 'background:#dc2626;color:#fff;padding:1px 6px;border-radius:3px;font-weight:600',
  unknown: 'background:#6b7280;color:#fff;padding:1px 6px;border-radius:3px;font-weight:600',
};

/** Print a probe result. Summary on the collapsed line, detail inside. */
export function logServerHealth(
  summary: ServerHealthSummary,
  logger: Pick<Console, 'groupCollapsed' | 'groupEnd' | 'log' | 'table' | 'warn' | 'info' | 'debug'> = console,
): void {
  const where = summary.notConfigured
    ? 'backend not configured'
    : `${summary.httpStatus ? `HTTP ${summary.httpStatus}` : 'no response'} · ${summary.latencyMs} ms`;

  const line = describeHealth(summary);

  /*
   * Identity first, because it has to be visible even when the probe says the
   * backend is fine — and because the healthy path below returns early.
   */
  const identityBroken = Boolean(summary.identity && (!summary.identity.ready || summary.identity.mismatch));

  /*
   * A healthy probe is not news.
   *
   * It used to print a `SOHAM backend OK HTTP 200 · 422 ms` line on every page
   * view — informational, but it is the first thing anyone reading this console
   * asks about, and burying real errors under a green line is worse than saying
   * nothing. Healthy runs now log at `debug`: gone from the default view, still
   * there for anyone who turns on verbose logging (or opens the Network tab,
   * where the same probe is visible as `GET /api/soham/health`).
   */
  if (summary.level === 'ok' && !identityBroken) {
    logger.debug(`SOHAM backend OK — ${where} · ${line}`);
    return;
  }

  logger.groupCollapsed(
    `%cSOHAM backend ${summary.level.toUpperCase()}%c ${where}`,
    LEVEL_STYLE[summary.level],
    'color:inherit;font-weight:400',
  );
  logger.log(line);

  // Only when the one-liner does not already say it — no point printing the
  // same failure twice.
  if (summary.error && !summary.notConfigured && !line.includes(summary.error)) {
    logger.warn('reason:', summary.error);
  }
  if (summary.notConfigured) {
    logger.info('set SOHAM_SERVER_URL and SOHAM_API_KEY on the host to enable the backend probe');
  }

  if (summary.services.length) {
    // A lookup table beats a wall of JSON when something is amber.
    logger.table(summary.services);
  }

  logger.log(
    'probe: GET /api/soham/health — the proxy attaches SOHAM_API_KEY server-side; ' +
      'no key and no backend URL reach this browser',
  );

  logger.groupEnd();

  /*
   * The warning sits *outside* the collapsed group on purpose: everything above
   * is hidden until someone expands it, and the point of a health check is that
   * a problem is visible without asking for it.
   */
  if (summary.level === 'down' || summary.level === 'degraded') {
    logger.warn(
      `[SOHAM] backend is ${summary.level}; chat and private features may not work. ` +
        'Full report: GET /api/health on the backend (needs the API key).',
    );
  }


  /*
   * Identity gets its own line even when the backend calls itself healthy.
   *
   * Every other failure shows up as something not working. This one shows up as
   * the product forgetting the user, which reads like a model problem — and
   * that is exactly how it was read for five days.
   */
  if (identityBroken && summary.identity) {
    logger.warn(
      '[SOHAM] the backend cannot verify sign-ins: signed-in requests will be served anonymously ' +
        `(provider: ${summary.identity.provider}). ${summary.identity.problem ?? ''}`.trim(),
    );
  }
}

let probedAt = 0;
let lastResult: Promise<ServerHealthSummary> | undefined;

/** Test hook: forget that a probe already ran on this page. */
export function __resetHealthProbeForTests(): void {
  probedAt = 0;
  lastResult = undefined;
}

/**
 * Run the probe once per page load and print it.
 *
 * Cheap enough to fire on every visit, but not on every React render: the
 * result is memoised, and a second call inside `MIN_PROBE_GAP_MS` reuses the
 * first instead of asking the backend again.
 */
export async function probeAndLogServerHealth(
  fetcher: HealthFetcher = proxyHealthFetcher,
  logger: Pick<
    Console,
    'groupCollapsed' | 'groupEnd' | 'log' | 'table' | 'warn' | 'info' | 'error' | 'debug'
  > = console,
): Promise<ServerHealthSummary> {
  if (lastResult && Date.now() - probedAt < MIN_PROBE_GAP_MS) return lastResult;

  probedAt = Date.now();
  lastResult = probeServerHealth(fetcher)
    .then(summary => {
      logServerHealth(summary, logger);
      return summary;
    })
    .catch((error: unknown) => {
      // `probeServerHealth` already absorbs failures; this is the last resort so
      // a broken console cannot break the page.
      logger.error('[SOHAM] backend health probe failed', error);
      return summarizeHealthPayload(undefined, 0, 0);
    });

  return lastResult;
}
