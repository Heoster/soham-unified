/**
 * The backend calling n8n — offline tests.
 *
 * n8n is a separate service on its own host, serving its editor under `/workflow`.
 * The backend never forwards browser traffic to it; the only traffic in that
 * direction is outbound, on request, from these two routes. So the things worth
 * pinning are the URL that gets built, the credentials that travel with it, and the
 * difference between the three ways it can fail:
 *
 *   · no n8n on this deployment        → 503 N8N_NOT_CONFIGURED (a configuration fact)
 *   · n8n is configured but down       → 502 N8N_UNREACHABLE   (an outage, maybe a cold start)
 *   · n8n answered and refused         → 502 N8N_UNAUTHORIZED / N8N_NOT_FOUND
 *
 * And the one that matters most: a webhook path is a single segment, because it is
 * concatenated into a URL that carries this server's credentials.
 */

import assert from 'node:assert/strict';
import type { Request, Response } from 'express';

import '../middleware/user-identity';
import '../middleware/request-id';
import { n8nCapability, n8nConfig, N8nError, triggerN8nWebhook, listN8nWorkflows } from '../n8n/client';
import { automationsCapabilityHandler, runAutomationHandler, __setN8nFetchForTests } from '../routes/automations';

let failures = 0;

async function check(name: string, run: () => Promise<void> | void) {
  try {
    await run();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${error instanceof Error ? error.message : String(error)}`);
  }
}

/* ─── A fetch double that records the request ───────────────────────────── */

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function fakeFetch(respond: { status?: number; body?: unknown; text?: string } | Error) {
  const calls: Call[] = [];

  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: String(init?.method ?? 'GET'),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });

    if (respond instanceof Error) throw respond;

    const status = respond.status ?? 200;
    const text = respond.text ?? (respond.body === undefined ? '' : JSON.stringify(respond.body));
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
    } as unknown as Response;
  }) as unknown as typeof fetch;

  return { impl, calls };
}

/* ─── Route harness ──────────────────────────────────────────────────────── */

function makeRequest(options: {
  method?: string;
  body?: unknown;
  params?: Record<string, string>;
  uid?: string | null;
}): Request {
  return {
    path: '/automations',
    originalUrl: '/api/automations',
    method: options.method ?? 'POST',
    requestId: 'test-n8n-request',
    headers: {},
    body: options.body ?? {},
    params: options.params ?? {},
    verifiedUserId: options.uid === undefined ? 'user-123' : options.uid,
  } as unknown as Request;
}

interface FakeResponse extends Response {
  statusCode: number;
  body: any;
}

function makeResponse(): FakeResponse {
  const res = {
    statusCode: 200,
    body: null as any,
    setHeader() {
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res as unknown as FakeResponse;
}

const N8N = 'https://soham-n8n.onrender.com/workflow';

async function main() {
  console.log('The backend calling n8n — offline tests\n');

  /* ── Configuration ─────────────────────────────────────────────────── */

  console.log('Configuration');

  await check('with no N8N_BASE_URL there is no n8n, and that is not an error', () => {
    delete process.env.N8N_BASE_URL;
    assert.equal(n8nConfig(), null);
    assert.deepEqual(n8nCapability(null).configured, false);
    assert.match(String(n8nCapability(null).variable), /N8N_BASE_URL/);
  });

  await check('the base URL keeps its /workflow prefix and loses the trailing slash', () => {
    process.env.N8N_BASE_URL = `${N8N}/`;
    const config = n8nConfig();
    assert.equal(
      config?.baseUrl,
      N8N,
      'n8n serves itself under the prefix it was configured with; the client must not add or remove it',
    );
  });

  await check('a malformed or non-HTTP base URL names the variable instead of failing obscurely', () => {
    process.env.N8N_BASE_URL = 'not a url';
    assert.throws(() => n8nConfig(), (error: unknown) => error instanceof N8nError && error.code === 'N8N_MISCONFIGURED');

    process.env.N8N_BASE_URL = 'ftp://example.com';
    assert.throws(() => n8nConfig(), (error: unknown) => error instanceof N8nError && error.code === 'N8N_MISCONFIGURED');
  });

  await check('the capability report shows host and prefix, never a secret', () => {
    process.env.N8N_BASE_URL = N8N;
    process.env.N8N_API_KEY = 'n8n-api-key-not-real';
    process.env.N8N_WEBHOOK_SECRET = 'webhook-secret-not-real';

    const report = n8nCapability(n8nConfig());
    const serialised = JSON.stringify(report);

    assert.equal(report.configured, true);
    assert.equal((report as any).host, 'https://soham-n8n.onrender.com');
    assert.equal((report as any).prefix, '/workflow');
    assert.equal((report as any).apiKeySet, true);
    assert.equal(serialised.includes('n8n-api-key-not-real'), false, 'the API key must never reach a client');
    assert.equal(serialised.includes('webhook-secret-not-real'), false);
  });

  /* ── The request itself ────────────────────────────────────────────── */

  console.log('\nThe request to n8n');

  await check('a webhook call goes to <base>/webhook/<path> — the prefix travels with the base', async () => {
    const fetchDouble = fakeFetch({ status: 200, body: { ok: true } });
    const config = n8nConfig()!;

    await triggerN8nWebhook(config, 'nightly-digest', { topic: 'x' }, { fetchImpl: fetchDouble.impl });

    assert.equal(fetchDouble.calls.length, 1);
    assert.equal(
      fetchDouble.calls[0].url,
      `${N8N}/webhook/nightly-digest`,
      'no rewriting anywhere in the middle: the base already carries n8n\'s /workflow prefix',
    );
    assert.equal(fetchDouble.calls[0].method, 'POST');
    assert.equal(JSON.parse(String(fetchDouble.calls[0].body)).topic, 'x');
  });

  await check('the webhook secret travels as a header, and the API key does not', async () => {
    const fetchDouble = fakeFetch({ status: 200, body: {} });
    await triggerN8nWebhook(n8nConfig()!, 'nightly-digest', {}, { fetchImpl: fetchDouble.impl });

    const headers = fetchDouble.calls[0].headers;
    assert.equal(headers['x-webhook-secret'], 'webhook-secret-not-real');
    assert.equal(headers['x-n8n-api-key'], undefined, 'a webhook is not the REST API; sending the key there is a leak');
    assert.equal(headers['content-type'], 'application/json');
  });

  await check('the REST API sends X-N8N-API-KEY, and refuses without one', async () => {
    const fetchDouble = fakeFetch({ status: 200, body: { data: [{ id: '1', name: 'digest', active: true }] } });
    await listN8nWorkflows(n8nConfig()!, { fetchImpl: fetchDouble.impl });

    assert.equal(fetchDouble.calls[0].url, `${N8N}/api/v1/workflows`);
    assert.equal(fetchDouble.calls[0].headers['x-n8n-api-key'], 'n8n-api-key-not-real');

    delete process.env.N8N_API_KEY;
    const withoutKey = fakeFetch({ status: 200, body: {} });
    await assert.rejects(
      () => listN8nWorkflows(n8nConfig()!, { fetchImpl: withoutKey.impl }),
      (error: unknown) => error instanceof N8nError && error.code === 'N8N_API_KEY_MISSING',
    );
    assert.equal(withoutKey.calls.length, 0, 'nothing is sent without the credential it needs');
    process.env.N8N_API_KEY = 'n8n-api-key-not-real';
  });

  await check('only active workflows are reported as runnable', async () => {
    const fetchDouble = fakeFetch({
      status: 200,
      body: { data: [{ id: '1', name: 'on', active: true }, { id: '2', name: 'off', active: false }] },
    });
    const result = await listN8nWorkflows(n8nConfig()!, { fetchImpl: fetchDouble.impl });
    assert.deepEqual(result.active, [{ id: '1', name: 'on' }]);
    assert.equal(result.total, 2);
  });

  /* ── Failures ──────────────────────────────────────────────────────── */

  console.log('\nHow it fails');

  await check('an unreachable n8n says so, and mentions the free-plan cold start', async () => {
    const fetchDouble = fakeFetch(new Error('fetch failed'));
    await assert.rejects(
      () => triggerN8nWebhook(n8nConfig()!, 'x', {}, { fetchImpl: fetchDouble.impl }),
      (error: unknown) => {
        assert.ok(error instanceof N8nError);
        assert.equal(error.code, 'N8N_UNREACHABLE');
        assert.equal(error.status, 502);
        assert.match(error.message, /waking up/);
        return true;
      },
    );
  });

  await check('401/403 from n8n is N8N_UNAUTHORIZED, not a client error', async () => {
    const fetchDouble = fakeFetch({ status: 401, body: { message: 'unauthorized' } });
    await assert.rejects(
      () => triggerN8nWebhook(n8nConfig()!, 'x', {}, { fetchImpl: fetchDouble.impl }),
      (error: unknown) => error instanceof N8nError && error.code === 'N8N_UNAUTHORIZED' && error.status === 502,
    );
  });

  await check('404 says the webhook does not exist yet, because that is the usual cause', async () => {
    const fetchDouble = fakeFetch({ status: 404, text: 'not found' });
    await assert.rejects(
      () => triggerN8nWebhook(n8nConfig()!, 'missing', {}, { fetchImpl: fetchDouble.impl }),
      (error: unknown) => {
        assert.ok(error instanceof N8nError);
        assert.equal(error.code, 'N8N_NOT_FOUND');
        assert.match(error.message, /active/);
        return true;
      },
    );
  });

  await check('any other upstream failure keeps its status visible', async () => {
    const fetchDouble = fakeFetch({ status: 500, text: 'boom' });
    await assert.rejects(
      () => triggerN8nWebhook(n8nConfig()!, 'x', {}, { fetchImpl: fetchDouble.impl }),
      (error: unknown) =>
        error instanceof N8nError && error.code === 'N8N_REQUEST_FAILED' && error.details.upstreamStatus === 500,
    );
  });

  /* ── The route ─────────────────────────────────────────────────────── */

  console.log('\nPOST /api/automations/:slug/run');

  await check('without a signed-in account nothing is started', async () => {
    const fetchDouble = fakeFetch({ status: 200, body: {} });
    __setN8nFetchForTests(fetchDouble.impl);

    const res = makeResponse();
    await runAutomationHandler(makeRequest({ params: { slug: 'nightly' }, uid: null }), res);

    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, 'AUTH_REQUIRED');
    assert.equal(fetchDouble.calls.length, 0);
  });

  await check('a webhook path that is not one segment is refused before any URL is built', async () => {
    const fetchDouble = fakeFetch({ status: 200, body: {} });
    __setN8nFetchForTests(fetchDouble.impl);

    for (const slug of ['../../api/v1/workflows', 'a/b', 'Up Per', 'has.dot', '']) {
      const res = makeResponse();
      await runAutomationHandler(makeRequest({ params: { slug } }), res);
      assert.equal(res.statusCode, 400, `slug ${JSON.stringify(slug)} must be refused`);
      assert.equal(res.body.error, 'INVALID_WEBHOOK');
    }

    assert.equal(
      fetchDouble.calls.length,
      0,
      'a path that escapes the webhook prefix would let a client reach n8n\'s API with this server\'s key',
    );
  });

  await check('with no n8n configured the answer is 503 naming N8N_BASE_URL', async () => {
    delete process.env.N8N_BASE_URL;
    const res = makeResponse();
    await runAutomationHandler(makeRequest({ params: { slug: 'nightly' } }), res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'N8N_NOT_CONFIGURED');
    assert.match(res.body.message, /N8N_BASE_URL/);
    process.env.N8N_BASE_URL = N8N;
  });

  await check('a run is accepted with 202 and n8n\'s own answer passed through', async () => {
    const fetchDouble = fakeFetch({ status: 200, body: { executionId: '42' } });
    __setN8nFetchForTests(fetchDouble.impl);

    const res = makeResponse();
    await runAutomationHandler(makeRequest({ params: { slug: 'nightly-digest' }, body: { topic: 'news' } }), res);

    assert.equal(res.statusCode, 202);
    assert.equal(res.body.success, true);
    assert.equal(res.body.automation, 'nightly-digest');
    assert.deepEqual(res.body.response, { executionId: '42' });
    assert.equal(fetchDouble.calls[0].url, `${N8N}/webhook/nightly-digest`);
    assert.equal(JSON.parse(String(fetchDouble.calls[0].body)).topic, 'news');
  });

  await check('an upstream failure is a named 502, never a 202 that hid it', async () => {
    __setN8nFetchForTests(fakeFetch(new Error('ECONNREFUSED')).impl);

    const res = makeResponse();
    await runAutomationHandler(makeRequest({ params: { slug: 'nightly' } }), res);

    assert.equal(res.statusCode, 502);
    assert.equal(res.body.error, 'N8N_UNREACHABLE');
  });

  await check('GET /api/automations reports the connection without leaking a credential', async () => {
    const res = makeResponse();
    automationsCapabilityHandler(makeRequest({ method: 'GET' }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.n8n.configured, true);
    assert.equal(res.body.n8n.prefix, '/workflow');
    assert.equal(JSON.stringify(res.body).includes('n8n-api-key-not-real'), false);
  });

  /* ── Clean up ──────────────────────────────────────────────────────── */

  __setN8nFetchForTests(null);
  delete process.env.N8N_BASE_URL;
  delete process.env.N8N_API_KEY;
  delete process.env.N8N_WEBHOOK_SECRET;

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(error => {
  console.error('Test run crashed:', error);
  process.exitCode = 1;
});
