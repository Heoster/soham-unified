/**
 * The console health probe.
 *
 * Two things are worth pinning here:
 *
 *   • what the browser is allowed to *print*. The backend's report names
 *     providers, env vars and every endpoint; the console gets a whitelist, not
 *     the document, because screenshots of it end up in issues.
 *   • that a broken backend degrades the message and nothing else — the probe
 *     must never throw into the page.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HEALTH_TIMEOUT_MS,
  MIN_PROBE_GAP_MS,
  __resetHealthProbeForTests,
  collectServices,
  describeHealth,
  logServerHealth,
  probeAndLogServerHealth,
  probeServerHealth,
  summarizeHealthPayload,
} from './server-health';

/** A trimmed copy of a real backend report (keys and docs URLs removed here too). */
const BACKEND_REPORT = {
  status: 'degraded',
  server: 'SOHAM Backend',
  version: '1.0.0',
  probeMode: false,
  system: {
    nodeVersion: 'v22.0.0',
    uptimeSeconds: 4021,
    uptimeHuman: '1h 7m',
    memoryMB: 144,
    environment: 'production',
    port: 8080,
  },
  summary: { totalProviders: 25, ok: 8, degraded: 17, down: 0, totalEndpoints: 34 },
  providers: {
    groq: { status: 'ok', configured: true, keyEnvVar: 'GROQ_API_KEY', docsUrl: 'https://console.groq.com' },
    google: { status: 'degraded', configured: false, keyEnvVar: 'GOOGLE_API_KEY', docsUrl: 'https://ai.google.dev' },
  },
  search: {
    jina: { status: 'ok', keyEnvVar: 'JINA_API_KEY' },
    firecrawl: { status: 'down', keyEnvVar: 'FIRECRAWL_API_KEY' },
  },
  memory: { supabase: { status: 'ok', keyEnvVar: 'SUPABASE_SERVICE_ROLE_KEY' } },
  models: { total: 9, available: 4, entries: [{ id: 'secret-model-entry' }] },
  endpoints: [{ method: 'GET', path: '/api/health', description: 'Detailed health report' }],
};

const logger = () => ({
  groupCollapsed: vi.fn(),
  groupEnd: vi.fn(),
  debug: vi.fn(),
  log: vi.fn(),
  table: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
});

beforeEach(() => {
  __resetHealthProbeForTests();
});

describe('summarizeHealthPayload', () => {
  it('reads the report into a summary', () => {
    const summary = summarizeHealthPayload(BACKEND_REPORT, 200, 183);

    expect(summary.reachable).toBe(true);
    expect(summary.level).toBe('degraded');
    expect(summary.httpStatus).toBe(200);
    expect(summary.latencyMs).toBe(183);
    expect(summary.server).toBe('SOHAM Backend');
    expect(summary.version).toBe('1.0.0');
    expect(summary.environment).toBe('production');
    expect(summary.uptime).toBe('1h 7m');
    expect(summary.memoryMB).toBe(144);
    expect(summary.models).toEqual({ total: 9, available: 4 });
    expect(summary.providers).toEqual({ total: 25, ok: 8, degraded: 17, down: 0 });
  });

  it('flattens providers and services into name + status', () => {
    const summary = summarizeHealthPayload(BACKEND_REPORT, 200, 10);

    expect(summary.services).toEqual([
      { category: 'providers', name: 'groq', status: 'ok' },
      { category: 'providers', name: 'google', status: 'degraded' },
      { category: 'search', name: 'jina', status: 'ok' },
      { category: 'search', name: 'firecrawl', status: 'down' },
      { category: 'memory', name: 'supabase', status: 'ok' },
    ]);
  });

  it('never carries the deployment map into the console', () => {
    const summary = summarizeHealthPayload(BACKEND_REPORT, 200, 10);
    const printed = JSON.stringify(summary);

    // Env-var names, docs URLs, the model catalogue and the endpoint list are
    // all in the payload and none of them belong in a screenshot.
    expect(printed).not.toContain('keyEnvVar');
    expect(printed).not.toContain('docsUrl');
    expect(printed).not.toContain('GROQ_API_KEY');
    expect(printed).not.toContain('secret-model-entry');
    expect(printed).not.toContain('/api/health');
    expect(Object.keys(summary)).not.toContain('endpoints');
  });

  it('treats a healthy backend as ok', () => {
    const summary = summarizeHealthPayload({ ...BACKEND_REPORT, status: 'ok' }, 200, 42);
    expect(summary.level).toBe('ok');
    expect(describeHealth(summary)).toContain('ok');
  });

  it('reports an unrecognised status as unknown rather than ok', () => {
    expect(summarizeHealthPayload({ ...BACKEND_REPORT, status: 'fine' }, 200, 5).level).toBe('unknown');
    expect(summarizeHealthPayload({ ...BACKEND_REPORT, status: undefined }, 200, 5).level).toBe('unknown');
  });

  it('turns a proxy misconfiguration into a clear instruction', () => {
    const summary = summarizeHealthPayload(
      { error: 'PROXY_NOT_CONFIGURED', message: 'The service is not configured.' },
      500,
      3,
    );

    expect(summary.reachable).toBe(false);
    expect(summary.level).toBe('down');
    expect(summary.notConfigured).toBe(true);
    expect(describeHealth(summary)).toContain('not configured');
  });

  it('keeps the proxy error code when the backend is unreachable', () => {
    const summary = summarizeHealthPayload({ error: 'UPSTREAM_UNAVAILABLE', message: 'Backend unreachable' }, 502, 12);

    expect(summary.error).toContain('UPSTREAM_UNAVAILABLE');
    expect(summary.notConfigured).toBeUndefined();
    expect(describeHealth(summary)).toContain('unreachable');
  });

  it('does not trust a non-object body', () => {
    for (const body of [undefined, null, 'ok', 42, ['status', 'ok']]) {
      const summary = summarizeHealthPayload(body, 200, 1);
      expect(summary.reachable).toBe(false);
      expect(summary.level).toBe('down');
      expect(summary.services).toEqual([]);
    }
  });
});

describe('collectServices', () => {
  it('ignores groups it does not know', () => {
    expect(collectServices({ voice: { browserTTS: { status: 'ok' } }, endpoints: [] })).toEqual([
      { category: 'voice', name: 'browserTTS', status: 'ok' },
    ]);
  });

  it('survives malformed entries', () => {
    expect(collectServices({ providers: { groq: null, google: 'ok' } })).toEqual([
      { category: 'providers', name: 'groq', status: 'unknown' },
      { category: 'providers', name: 'google', status: 'unknown' },
    ]);
  });
});

describe('describeHealth', () => {
  it('summarises a reachable backend on one line', () => {
    const line = describeHealth(summarizeHealthPayload(BACKEND_REPORT, 200, 183));

    expect(line).toContain('SOHAM Backend 1.0.0');
    expect(line).toContain('up 1h 7m');
    expect(line).toContain('4/9 models');
    expect(line).toContain('183 ms');
  });

  it('says why it could not reach the backend', () => {
    const line = describeHealth(summarizeHealthPayload(undefined, 0, 8001));
    expect(line).toContain('unreachable');
    expect(line).toContain('HTTP 0');
  });
});

describe('probeServerHealth', () => {
  it('probes the proxy path, not the backend', async () => {
    const fetcher = vi.fn(async () => ({ status: 200, body: BACKEND_REPORT }));

    const summary = await probeServerHealth(fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [path, init] = fetcher.mock.calls[0];
    expect(path).toBe('/health');
    expect(init.method).toBe('GET');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(summary.level).toBe('degraded');
  });

  it('reports a thrown request as down instead of throwing', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });

    const summary = await probeServerHealth(fetcher);

    expect(summary.reachable).toBe(false);
    expect(summary.level).toBe('down');
    expect(summary.httpStatus).toBe(0);
    expect(summary.error).toContain('Failed to fetch');
  });
});

describe('logServerHealth', () => {
  it('prints a collapsed summary with a table of services', () => {
    const sink = logger();

    logServerHealth(summarizeHealthPayload(BACKEND_REPORT, 200, 55), sink);

    expect(sink.groupCollapsed).toHaveBeenCalledTimes(1);
    expect(String(sink.groupCollapsed.mock.calls[0][0])).toContain('SOHAM backend DEGRADED');
    expect(sink.table).toHaveBeenCalledWith(expect.objectContaining({ length: 5 }));
    // The note that reassures whoever reads the console that no key is here.
    expect(String(sink.log.mock.calls.at(-1)?.[0])).toContain('proxy attaches SOHAM_API_KEY server-side');
    expect(sink.warn).toHaveBeenCalled();
  });

  it('warns outside the collapsed group, so a problem is visible unexpanded', () => {
    const order: string[] = [];
    const sink = {
      groupCollapsed: vi.fn(() => void order.push('groupCollapsed')),
      groupEnd: vi.fn(() => void order.push('groupEnd')),
      log: vi.fn(),
      table: vi.fn(),
      warn: vi.fn(() => void order.push('warn')),
      info: vi.fn(),
      error: vi.fn(),
    };

    logServerHealth(summarizeHealthPayload(BACKEND_REPORT, 200, 10), sink);

    expect(order.indexOf('groupEnd')).toBeGreaterThan(order.indexOf('groupCollapsed'));
    expect(order.at(-1)).toBe('warn');
  });

  it('stays quiet when everything is ok', () => {
    const sink = logger();

    logServerHealth(summarizeHealthPayload({ ...BACKEND_REPORT, status: 'ok' }, 200, 10), sink);

    expect(sink.warn).not.toHaveBeenCalled();
  });

  it('says out loud when the backend cannot verify sign-ins', () => {
    /*
     * The December 2026 failure mode: every provider healthy, chat working,
     * and every signed-in answer quietly anonymous. It has to be louder than a
     * collapsed group.
     */
    const sink = logger();
    const report = {
      ...BACKEND_REPORT,
      status: 'degraded',
      identity: {
        provider: 'supabase',
        ready: true,
        mismatch: true,
        project: 'soham-prod',
        problem: 'This server verifies tokens with Supabase, but it is configured for the Firebase project',
        hint: 'Set USER_AUTH_PROVIDER=firebase',
      },
    };

    logServerHealth(summarizeHealthPayload(report, 200, 20), sink);

    const warning = String(sink.warn.mock.calls.at(-1)?.[0]);
    expect(warning).toContain('cannot verify sign-ins');
    expect(warning).toContain('served anonymously');
    // The project id and hint stay on the server; the console is screenshotted.
    expect(warning).not.toContain('soham-prod');
    expect(warning).not.toContain('USER_AUTH_PROVIDER');
  });

  it('keeps identity in the one-line summary', () => {
    const healthy = summarizeHealthPayload(
      { ...BACKEND_REPORT, identity: { provider: 'firebase', ready: true, mismatch: false } },
      200,
      12,
    );
    expect(describeHealth(healthy)).toContain('identity via firebase');

    const broken = summarizeHealthPayload(
      { ...BACKEND_REPORT, identity: { provider: 'supabase', ready: true, mismatch: true } },
      200,
      12,
    );
    expect(describeHealth(broken)).toContain('identity BROKEN');
  });

  it('ignores an identity block it cannot read', () => {
    const summary = summarizeHealthPayload({ ...BACKEND_REPORT, identity: { provider: 'firebase' } }, 200, 5);
    expect(summary.identity).toBeUndefined();
  });

  /*
   * A healthy probe used to print `SOHAM backend OK HTTP 200 · 422 ms` on every
   * page view. Informational — but it is the first line anyone reads in this
   * console, and a green line above real errors teaches people to ignore the
   * console. Healthy runs are `debug` only.
   */
  const HEALTHY_REPORT = {
    status: 'ok',
    server: 'soham-backend',
    summary: { totalProviders: 25, ok: 25, degraded: 0, down: 0, totalEndpoints: 34 },
    providers: { groq: { status: 'ok', configured: true, keyEnvVar: 'GROQ_API_KEY' } },
  };

  it('says nothing at info level when everything is healthy', () => {
    const sink = logger();

    logServerHealth(summarizeHealthPayload(HEALTHY_REPORT, 200, 422), sink);

    expect(sink.groupCollapsed).not.toHaveBeenCalled();
    expect(sink.log).not.toHaveBeenCalled();
    expect(sink.warn).not.toHaveBeenCalled();
    // Still findable with verbose logging on.
    expect(String(sink.debug.mock.calls[0]?.[0])).toContain('SOHAM backend OK');
  });

  it('still warns about identity when the backend calls itself healthy', () => {
    /*
     * The trap in the quiet path: a healthy backend that cannot verify tokens
     * logs nothing at info level, so the one failure mode that is invisible to
     * users must escape it. Without this, misconfiguring Firebase would remove
     * the only line that names it.
     */
    const sink = logger();

    logServerHealth(
      summarizeHealthPayload(
        { ...HEALTHY_REPORT, identity: { provider: 'firebase', ready: false, problem: 'KEY_SET_UNAVAILABLE' } },
        200,
        422,
      ),
      sink,
    );

    expect(String(sink.warn.mock.calls[0]?.[0])).toContain('cannot verify sign-ins');
    // And the detail is available, not just a one-liner.
    expect(sink.groupCollapsed).toHaveBeenCalledTimes(1);
  });

  it('warns loudly when the backend is down', () => {
    const sink = logger();

    logServerHealth(summarizeHealthPayload({ error: 'UPSTREAM_UNAVAILABLE' }, 502, 9), sink);

    expect(String(sink.warn.mock.calls.at(-1)?.[0])).toContain('backend is down');
  });
});

describe('probeAndLogServerHealth', () => {
  it('probes once and reuses the result inside the debounce window', async () => {
    const sink = logger();
    const fetcher = vi.fn(async () => ({ status: 200, body: BACKEND_REPORT }));

    const first = await probeAndLogServerHealth(fetcher, sink);
    const second = await probeAndLogServerHealth(fetcher, sink);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(sink.groupCollapsed).toHaveBeenCalledTimes(1);
  });

  it('probes again after the window has passed', async () => {
    const sink = logger();
    const fetcher = vi.fn(async () => ({ status: 200, body: BACKEND_REPORT }));

    await probeAndLogServerHealth(fetcher, sink);
    // Pretend the page has been open a while.
    vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + MIN_PROBE_GAP_MS + 1);
    await probeAndLogServerHealth(fetcher, sink);

    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('never rejects, even when the transport explodes', async () => {
    const sink = logger();
    const fetcher = vi.fn(async () => {
      throw new Error('boom');
    });

    await expect(probeAndLogServerHealth(fetcher, sink)).resolves.toMatchObject({ level: 'down' });
  });

  it('uses a bounded timeout', () => {
    expect(HEALTH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(HEALTH_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });
});
