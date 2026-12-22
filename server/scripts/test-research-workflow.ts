/**
 * The research workflow plane — offline tests.
 *
 * Three things are pinned here, and each is a way the feature could be wrong in
 * production without any test failing elsewhere:
 *
 *   1. **The machine credential.** The workflow service holds the same API key every
 *      client has. If its extra token were ignored, or accepted on any route, a
 *      second service would silently hold the whole private surface.
 *   2. **Run handles.** A handle is a bearer reference to a report. It must be signed
 *      for one account, tamper-evident, and refuse to be a path traversal.
 *   3. **Render's vocabulary.** `paused`, `suspended` and `sleeping` are all "still
 *      working"; `succeeded` and `failed` are terminal; and a failed run must say
 *      why rather than return an empty report.
 *
 * Everything is driven directly — middlewares and handlers, with a fake runner —
 * so no Render account, network call or server process is involved.
 */

import assert from 'node:assert/strict';
import type { Request, Response } from 'express';

// Imported first on purpose: `server.ts` loads identity before the access policy,
// and the two Express augmentations (`verifiedUserId`, `requestId`) have to be in
// scope the same way they are in production.
import '../middleware/user-identity';
import '../middleware/request-id';
import { workflowServiceMiddleware, tokensMatch, SERVICE_ALLOWED_PREFIXES } from '../middleware/service-caller';
import { accessPolicyMiddleware, __resetAccessPolicyForTests } from '../middleware/access-policy';
import {
  createResearchClient,
  describeRunFailure,
  mapRunState,
  researchCapability,
  researchConfigFromEnv,
  signRunHandle,
  translateRenderError,
  verifyRunHandle,
  ResearchWorkflowError,
  type FlowRunner,
  type ResearchConfig,
} from '../research/workflow-client';
import { readPageHandler } from '../routes/ai/read-page';
import { researchCapabilityHandler, __resetResearchClientForTests } from '../routes/research';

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

const SECRET = 'test-workflow-token-not-real';
const HANDLE_SECRET = 'test-handle-secret-not-real';

/* ─── Request/response doubles ────────────────────────────────────────────── */

function makeRequest(options: {
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  uid?: string;
  params?: Record<string, string>;
}): Request {
  return {
    path: options.path,
    originalUrl: `/api${options.path}`,
    method: options.method ?? 'GET',
    requestId: 'test-request',
    headers: options.headers ?? {},
    body: options.body ?? {},
    params: options.params ?? {},
    ip: '203.0.113.9',
    socket: { remoteAddress: '203.0.113.9' },
    verifiedUserId: options.uid,
  } as unknown as Request;
}

interface FakeResponse extends Response {
  statusCode: number;
  body: any;
  headers: Record<string, string>;
}

function makeResponse(): FakeResponse {
  const res = {
    statusCode: 200,
    body: null as any,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      res.headers[name] = value;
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

/** Run a middleware and report what it did. */
function runMiddleware(
  middleware: (req: Request, res: Response, next: (error?: unknown) => void) => void,
  req: Request,
  res: FakeResponse,
): Promise<{ passed: boolean; error?: unknown }> {
  return new Promise(resolve => {
    middleware(req, res, (error?: unknown) => resolve({ passed: true, error }));
    // A middleware that answered never calls next(); give it a tick to settle.
    setImmediate(() => resolve({ passed: false }));
  });
}

/* ─── The machine credential ──────────────────────────────────────────────── */

async function serviceCallerTests() {
  console.log('\nWorkflow service token');

  await check('a request with no token is left alone', async () => {
    const req = makeRequest({ path: '/ai/search' });
    const res = makeResponse();
    const result = await runMiddleware(workflowServiceMiddleware({ token: SECRET }), req, res);
    assert.equal(result.passed, true);
    assert.equal(req.serviceCaller, undefined);
  });

  await check('a valid token on an allowed route is accepted', async () => {
    const req = makeRequest({ path: '/ai/search', headers: { 'x-workflow-token': SECRET } });
    const res = makeResponse();
    const result = await runMiddleware(workflowServiceMiddleware({ token: SECRET }), req, res);
    assert.equal(result.passed, true);
    assert.equal(req.serviceCaller, 'workflow');
  });

  await check('every route the workflow service needs is on the allowlist', () => {
    for (const path of ['/ai/search', '/ai/read-page', '/agent/model']) {
      assert.ok(SERVICE_ALLOWED_PREFIXES.includes(path), `${path} must be callable by the workflow service`);
    }
  });

  await check('a valid token cannot reach a route outside the allowlist', async () => {
    const req = makeRequest({ path: '/memory/profile/abc', headers: { 'x-workflow-token': SECRET } });
    const res = makeResponse();
    const result = await runMiddleware(workflowServiceMiddleware({ token: SECRET }), req, res);
    assert.equal(result.passed, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error, 'SERVICE_ROUTE_FORBIDDEN');
    assert.match(res.body.message, /\/api\/ai\/read-page/);
  });

  await check('a wrong token is refused with 401', async () => {
    const req = makeRequest({ path: '/ai/search', headers: { 'x-workflow-token': 'nope' } });
    const res = makeResponse();
    const result = await runMiddleware(workflowServiceMiddleware({ token: SECRET }), req, res);
    assert.equal(result.passed, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, 'INVALID_SERVICE_TOKEN');
  });

  await check('an unconfigured server refuses the header instead of failing open', async () => {
    const req = makeRequest({ path: '/ai/search', headers: { 'x-workflow-token': SECRET } });
    const res = makeResponse();
    const result = await runMiddleware(workflowServiceMiddleware({ token: '' }), req, res);
    assert.equal(result.passed, false);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'SERVICE_CALLS_NOT_CONFIGURED');
    assert.match(res.body.message, /WORKFLOW_SERVICE_TOKEN/);
  });

  await check('token comparison rejects a prefix and a longer string', () => {
    assert.equal(tokensMatch(SECRET, SECRET), true);
    assert.equal(tokensMatch(SECRET.slice(0, -1), SECRET), false);
    assert.equal(tokensMatch(`${SECRET}x`, SECRET), false);
    assert.equal(tokensMatch('', SECRET), false);
  });

  await check('the access policy does not meter the workflow service', async () => {
    __resetAccessPolicyForTests();
    const policy = accessPolicyMiddleware({ anonymousDaily: 1, perUserPerMinute: 0 });

    // One anonymous human, who spends their single allowance on the first call.
    const human = makeRequest({ path: '/ai/search' });
    const firstHuman = await runMiddleware(policy, human, makeResponse());
    assert.equal(firstHuman.passed, true);

    const secondHuman = await runMiddleware(policy, makeRequest({ path: '/ai/search' }), makeResponse());
    assert.equal(secondHuman.passed, false, 'the human is capped after one call');

    // The workflow service, from the same address, is not counted at all.
    for (let index = 0; index < 5; index++) {
      const req = makeRequest({ path: '/ai/search', headers: { 'x-workflow-token': SECRET } });
      req.serviceCaller = 'workflow';
      const result = await runMiddleware(policy, req, makeResponse());
      assert.equal(result.passed, true, 'service calls must not consume a visitor allowance');
    }
  });
}

/* ─── Handles ────────────────────────────────────────────────────────────── */

function handleTests() {
  console.log('\nRun handles');

  check('a handle round-trips for the account that owns it', () => {
    const handle = signRunHandle('frn-abc123', 'user-1', HANDLE_SECRET);
    assert.equal(verifyRunHandle(handle, 'user-1', HANDLE_SECRET), 'frn-abc123');
  });

  check('another account cannot use the handle', () => {
    const handle = signRunHandle('frn-abc123', 'user-1', HANDLE_SECRET);
    assert.equal(verifyRunHandle(handle, 'user-2', HANDLE_SECRET), null);
  });

  check('a tampered signature is refused', () => {
    const handle = signRunHandle('frn-abc123', 'user-1', HANDLE_SECRET);
    const [runId, mac] = handle.split('.');
    const flipped = mac.slice(0, -1) + (mac.endsWith('a') ? 'b' : 'a');
    assert.equal(verifyRunHandle(`${runId}.${flipped}`, 'user-1', HANDLE_SECRET), null);
  });

  check('a swapped run id is refused', () => {
    const handle = signRunHandle('frn-abc123', 'user-1', HANDLE_SECRET);
    const mac = handle.split('.')[1];
    assert.equal(verifyRunHandle(`frn-other.${mac}`, 'user-1', HANDLE_SECRET), null);
  });

  check('a handle cannot smuggle a path back into Render', () => {
    for (const candidate of ['../../etc/passwd.abc', 'frn-abc123', '.abc', 'frn x.abc']) {
      assert.equal(verifyRunHandle(candidate, 'user-1', HANDLE_SECRET), null, `${candidate} must be refused`);
    }
  });

  check('a different secret produces no match', () => {
    const handle = signRunHandle('frn-abc123', 'user-1', HANDLE_SECRET);
    assert.equal(verifyRunHandle(handle, 'user-1', 'another-secret'), null);
  });
}

/* ─── Status translation ─────────────────────────────────────────────────── */

function statusTests() {
  console.log('\nRender vocabulary');

  check('every in-flight status maps to a state that says "keep polling"', () => {
    for (const status of ['pending', 'running', 'paused', 'suspended', 'sleeping']) {
      const state = mapRunState(status);
      assert.ok(state === 'queued' || state === 'running', `${status} → ${state}`);
    }
  });

  check('terminal statuses are terminal', () => {
    assert.equal(mapRunState('succeeded'), 'succeeded');
    assert.equal(mapRunState('completed'), 'succeeded');
    assert.equal(mapRunState('failed'), 'failed');
    assert.equal(mapRunState('canceled'), 'canceled');
    assert.equal(mapRunState('cancelled'), 'canceled');
  });

  check('an unknown status is treated as in flight, not as failure', () => {
    assert.equal(mapRunState('paused_for_input'), 'running');
  });

  check('a failure message prefers the workflow service\'s own words', () => {
    const message = describeRunFailure({
      status: 'failed',
      error: 'NO_EVIDENCE: Read 3 pages but found no claim that could be quoted back to its source.',
    });
    assert.match(message, /NO_EVIDENCE/);
  });

  check('error details are appended when they add something', () => {
    const message = describeRunFailure({
      status: 'failed',
      error: 'Step failed',
      errorDetails: { message: 'planner step threw' },
    });
    assert.match(message, /Step failed/);
    assert.match(message, /planner step threw/);
  });

  check('a failed run with no message still says something useful', () => {
    const message = describeRunFailure({ status: 'failed' });
    assert.match(message, /logs/);
  });
}

/* ─── The client, with a fake runner ─────────────────────────────────────── */

const CONFIG: ResearchConfig = {
  apiKey: 'rnd_test_not_real',
  slug: 'soham-research',
  flowName: 'deepResearch',
  handleSecret: HANDLE_SECRET,
};

function fakeRunner(overrides: Partial<FlowRunner> & { details?: any } = {}): FlowRunner & { calls: any[] } {
  const calls: any[] = [];

  return {
    calls,
    async startFlow(slug, input, options) {
      calls.push({ kind: 'startFlow', slug, input, options });
      return { id: 'frn-abc123', status: 'pending' };
    },
    async getFlowRun(id) {
      calls.push({ kind: 'getFlowRun', id });
      if (overrides.details instanceof Error) throw overrides.details;
      return overrides.details ?? { id, status: 'running', results: [] };
    },
    async cancelFlowRun(id) {
      calls.push({ kind: 'cancelFlowRun', id });
    },
  };
}

async function clientTests() {
  console.log('\nResearch client');

  await check('capability names the missing variable instead of pretending', () => {
    const capability = researchCapability({ slug: 'soham-research', flowName: 'deepResearch' });
    assert.equal(capability.enabled, false);
    assert.equal(capability.code, 'RESEARCH_NOT_CONFIGURED');
    assert.match(capability.reason ?? '', /RENDER_API_KEY/);
    assert.equal(capability.flowSlug, 'soham-research/deepResearch');
  });

  await check('an enabled deployment reports its flow slug', () => {
    const capability = researchCapability(CONFIG);
    assert.equal(capability.enabled, true);
    assert.equal(capability.reason, null);
  });

  await check('starting a run posts one positional object and returns a signed handle', async () => {
    const runner = fakeRunner();
    const research = createResearchClient(CONFIG, runner);
    const started = await research.start({
      question: 'Did regional emissions fall in 2026?',
      depth: 'standard',
      userId: 'user-1',
      idempotencyKey: 'req-1',
    });

    assert.equal(started.runId, 'frn-abc123');
    assert.equal(started.flowSlug, 'soham-research/deepResearch');
    assert.equal(verifyRunHandle(started.handle, 'user-1', HANDLE_SECRET), 'frn-abc123');

    const call = runner.calls[0];
    assert.equal(call.slug, 'soham-research/deepResearch');
    assert.equal(call.input.length, 1, 'the flow takes one positional argument');
    assert.equal(call.input[0].question, 'Did regional emissions fall in 2026?');
    assert.equal(call.input[0].depth, 'standard');
    assert.equal(call.options.idempotencyKey, 'req-1', 'a retried request must not double-start a run');
  });

  await check('a run without a Render key fails with 501, not a crash', async () => {
    const research = createResearchClient({ slug: 'soham-research', flowName: 'deepResearch' });
    await assert.rejects(
      () => research.start({ question: 'A long enough question', depth: 'quick', userId: 'u' }),
      (error: unknown) => {
        assert.ok(error instanceof ResearchWorkflowError);
        assert.equal(error.status, 501);
        assert.equal(error.code, 'RESEARCH_NOT_CONFIGURED');
        return true;
      },
    );
  });

  await check('a succeeded run returns the report and nothing else', async () => {
    const report = { markdown: '# Report', citations: [], stats: {} };
    const research = createResearchClient(CONFIG, fakeRunner({ details: { id: 'frn-abc123', status: 'succeeded', results: [report] } }));
    const status = await research.status('frn-abc123');
    assert.equal(status.state, 'succeeded');
    assert.deepEqual(status.report, report);
    assert.equal(status.error, null);
  });

  await check('an in-flight run carries no report even if results are present', async () => {
    const research = createResearchClient(CONFIG, fakeRunner({ details: { id: 'frn-abc123', status: 'suspended', results: [{ partial: true }] } }));
    const status = await research.status('frn-abc123');
    assert.equal(status.report, null);
    assert.equal(status.rawStatus, 'suspended');
  });

  await check('a failed run reports why, with no report attached', async () => {
    const research = createResearchClient(
      CONFIG,
      fakeRunner({ details: { id: 'frn-abc123', status: 'failed', results: [], error: 'NO_SOURCES: no provider returned a result' } }),
    );
    const status = await research.status('frn-abc123');
    assert.equal(status.state, 'failed');
    assert.equal(status.report, null);
    assert.match(status.error ?? '', /NO_SOURCES/);
  });

  await check('a 404 from Render becomes RESEARCH_RUN_NOT_FOUND', async () => {
    const error = Object.assign(new Error('Not found'), { status: 404 });
    const research = createResearchClient(CONFIG, fakeRunner({ details: error }));
    await assert.rejects(
      () => research.status('frn-abc123'),
      (caught: unknown) => {
        assert.ok(caught instanceof ResearchWorkflowError);
        assert.equal(caught.code, 'RESEARCH_RUN_NOT_FOUND');
        assert.equal(caught.status, 404);
        return true;
      },
    );
  });

  await check('a 403 becomes RESEARCH_AUTH_FAILED and names the scope', () => {
    const translated = translateRenderError(Object.assign(new Error('Forbidden'), { status: 403 }), 'soham-research/deepResearch');
    assert.equal(translated.code, 'RESEARCH_AUTH_FAILED');
    assert.match(translated.message, /Workflows > Read/);
  });

  await check('a 429 becomes RESEARCH_RATE_LIMITED', () => {
    const translated = translateRenderError(Object.assign(new Error('Too many requests'), { status: 429 }), 'soham-research/deepResearch');
    assert.equal(translated.code, 'RESEARCH_RATE_LIMITED');
    assert.equal(translated.status, 429);
  });

  await check('a network failure becomes RESEARCH_UNAVAILABLE with the cause', () => {
    const translated = translateRenderError(new Error('fetch failed'), 'soham-research/deepResearch');
    assert.equal(translated.code, 'RESEARCH_UNAVAILABLE');
    assert.match(translated.message, /fetch failed/);
  });

  await check('a malformed run id never reaches Render', async () => {
    const runner = fakeRunner();
    const research = createResearchClient(CONFIG, runner);
    await assert.rejects(
      () => research.status('../../admin'),
      (error: unknown) => {
        assert.ok(error instanceof ResearchWorkflowError);
        assert.equal(error.code, 'RESEARCH_RUN_NOT_FOUND');
        return true;
      },
    );
    assert.equal(runner.calls.length, 0, 'the runner must not be called at all');
  });

  await check('cancel asks Render to stop the run', async () => {
    const runner = fakeRunner();
    const research = createResearchClient(CONFIG, runner);
    await research.cancel('frn-abc123');
    assert.deepEqual(runner.calls.map(call => call.kind), ['cancelFlowRun']);
  });

  await check('the environment is read the way the docs describe', () => {
    const config = researchConfigFromEnv({
      RENDER_API_KEY: 'rnd_test',
      RESEARCH_WORKFLOW_SLUG: 'soham-research',
      SOHAM_API_KEY: 'soham-key',
    } as NodeJS.ProcessEnv);

    assert.equal(config.apiKey, 'rnd_test');
    assert.equal(config.flowName, 'deepResearch');
    assert.equal(config.handleSecret, 'soham-key', 'the API key is the fallback handle secret');
  });
}

/* ─── Routes ─────────────────────────────────────────────────────────────── */

async function routeTests() {
  console.log('\nRoutes');

  await check('GET /api/research reports unavailable without a key, with the reason', async () => {
    const savedKey = process.env.RENDER_API_KEY;
    const savedSlug = process.env.RESEARCH_WORKFLOW_SLUG;
    delete process.env.RENDER_API_KEY;
    __resetResearchClientForTests();

    const res = makeResponse();
    await researchCapabilityHandler(makeRequest({ path: '/research' }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.available, false);
    assert.match(res.body.reason, /RENDER_API_KEY/);

    if (savedKey !== undefined) process.env.RENDER_API_KEY = savedKey;
    if (savedSlug !== undefined) process.env.RESEARCH_WORKFLOW_SLUG = savedSlug;
    __resetResearchClientForTests();
  });

  await check('POST /api/research refuses an anonymous caller', async () => {
    const { startResearchHandler } = await import('../routes/research');
    const res = makeResponse();
    await startResearchHandler(
      makeRequest({ path: '/research', method: 'POST', body: { question: 'Did regional emissions fall in 2026?' } }),
      res,
    );
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, 'AUTH_REQUIRED');
  });

  await check('POST /api/research refuses a question too short to research', async () => {
    const { startResearchHandler } = await import('../routes/research');
    const res = makeResponse();
    await startResearchHandler(
      makeRequest({ path: '/research', method: 'POST', uid: 'user-1', body: { question: 'emit' } }),
      res,
    );
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'QUESTION_TOO_SHORT');
  });

  await check('POST /api/research names the missing Render key once the question is valid', async () => {
    const savedKey = process.env.RENDER_API_KEY;
    delete process.env.RENDER_API_KEY;
    __resetResearchClientForTests();

    const { startResearchHandler } = await import('../routes/research');
    const res = makeResponse();
    await startResearchHandler(
      makeRequest({ path: '/research', method: 'POST', uid: 'user-1', body: { question: 'Did regional emissions fall in 2026?' } }),
      res,
    );

    // Identity and question pass, then the missing key is named rather than 500.
    assert.equal(res.statusCode, 501);
    assert.equal(res.body.error, 'RESEARCH_NOT_CONFIGURED');
    assert.match(res.body.message, /RENDER_API_KEY/);

    if (savedKey !== undefined) process.env.RENDER_API_KEY = savedKey;
    __resetResearchClientForTests();
  });

  await check('GET /api/research/:handle refuses a handle from another account', async () => {
    const { getResearchHandler } = await import('../routes/research');
    const res = makeResponse();

    process.env.RENDER_API_KEY = 'rnd_test_not_real';
    process.env.SOHAM_API_KEY = HANDLE_SECRET;
    __resetResearchClientForTests();

    const handle = signRunHandle('frn-abc123', 'someone-else', HANDLE_SECRET);
    await getResearchHandler(
      makeRequest({ path: `/research/${handle}`, uid: 'user-1', params: { handle } }),
      res,
    );

    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error, 'RESEARCH_HANDLE_MISMATCH');

    delete process.env.RENDER_API_KEY;
    __resetResearchClientForTests();
  });

  await check('POST /api/ai/read-page refuses a private address before any fetch', async () => {
    const res = makeResponse();
    await readPageHandler(
      makeRequest({ path: '/ai/read-page', method: 'POST', body: { url: 'http://169.254.169.254/latest/meta-data/' } }),
      res,
    );
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.error, 'URL_REFUSED');
    assert.equal(res.body.code, 'BLOCKED_HOST');
  });

  await check('POST /api/ai/read-page refuses a non-URL', async () => {
    const res = makeResponse();
    await readPageHandler(makeRequest({ path: '/ai/read-page', method: 'POST', body: { url: 'not a url' } }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'BAD_URL');
  });
}

/* ─── Entry point ────────────────────────────────────────────────────────── */

async function main() {
  console.log('Research workflow plane — offline tests\n');

  await serviceCallerTests();
  handleTests();
  statusTests();
  await clientTests();
  await routeTests();

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(error => {
  console.error('Test run crashed:', error);
  process.exitCode = 1;
});
