/**
 * The scheduled research trigger — offline tests.
 *
 * An external cron (cron-job.org, a GitHub Action, n8n) is a machine nobody
 * watches: if it is configured for every minute, it will call every minute and
 * nothing will complain until the bill. So the behaviour that matters is not "does
 * it start a run" — it is what happens on the second, third and thousandth call.
 *
 * Pinned here:
 *
 *   · the route is dead (503) unless CRON_SECRET is set, and 401 on a wrong secret;
 *   · a repeated topic inside the window is refused with the seconds to wait, and
 *     no run is started;
 *   · a retry of the same slot carries one idempotency key, so Render returns the
 *     run already going instead of starting a second;
 *   · a failed start releases its slot, so a transient error does not block the
 *     next scheduled attempt for a whole interval;
 *   · the status route reads a scheduled run back without inventing a user.
 *
 * Everything runs with a fake research client: no Render account, no network.
 */

import assert from 'node:assert/strict';
import type { Request, Response } from 'express';

import '../middleware/user-identity';
import '../middleware/request-id';
import { startScheduledResearchHandler, getScheduledResearchHandler, __resetCronGuardForTests } from '../routes/jobs';
import { __setResearchClientForTests, __resetResearchClientForTests } from '../routes/research';
import { ResearchWorkflowError, type ResearchClient, type ResearchRunStatus, type StartedResearchRun } from '../research/workflow-client';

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

const CRON_SECRET = 'test-cron-secret-not-real';

interface RecordedStart {
  question: string;
  depth: string;
  userId: string;
  idempotencyKey?: string;
}

/** A research client that records what it was asked and returns a canned run. */
function fakeClient(options: {
  failWith?: Error;
  status?: Partial<ResearchRunStatus>;
} = {}): ResearchClient & { starts: RecordedStart[] } {
  const starts: RecordedStart[] = [];
  let counter = 0;

  return {
    starts,
    capability: () => ({ enabled: true, flowSlug: 'soham-research/deepResearch', reason: null, code: null }),

    async start(input) {
      starts.push({
        question: input.question,
        depth: input.depth,
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
      });
      if (options.failWith) throw options.failWith;
      counter++;
      return {
        runId: `frn-scheduled-${counter}`,
        handle: 'unused.for-a-scheduled-run',
        flowSlug: 'soham-research/deepResearch',
        state: 'queued',
        rawStatus: 'pending',
      } satisfies StartedResearchRun;
    },

    async status(runId) {
      return {
        runId,
        state: 'succeeded',
        rawStatus: 'succeeded',
        report: { markdown: '# Scheduled report', citations: [], stats: {} },
        error: null,
        startedAt: '2026-12-15T06:00:00.000Z',
        completedAt: '2026-12-15T06:03:12.000Z',
        attempts: 1,
        ...options.status,
      } satisfies ResearchRunStatus;
    },

    async cancel() {},
  };
}

function makeRequest(options: {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  params?: Record<string, string>;
}): Request {
  return {
    path: '/jobs/research-digest',
    originalUrl: '/api/jobs/research-digest',
    method: options.method ?? 'POST',
    requestId: 'test-cron-request',
    headers: options.headers ?? {},
    body: options.body ?? {},
    params: options.params ?? {},
    ip: '203.0.113.9',
    socket: { remoteAddress: '203.0.113.9' },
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

const TOPIC = 'Did regional emissions fall this month, and what do the sources disagree about?';

function cronRequest(body: unknown = { question: TOPIC }, secret = CRON_SECRET) {
  return makeRequest({ body, headers: { 'x-cron-secret': secret } });
}

async function main() {
  console.log('Scheduled research trigger — offline tests\n');

  /* ── The credential ─────────────────────────────────────────────────── */

  console.log('The cron secret');

  await check('without CRON_SECRET the route is dead, and says which variable', async () => {
    delete process.env.CRON_SECRET;
    const client = fakeClient();
    __setResearchClientForTests(client);

    const res = makeResponse();
    await startScheduledResearchHandler(cronRequest(), res);

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, 'CRON_NOT_CONFIGURED');
    assert.match(res.body.message, /CRON_SECRET/);
    assert.equal(client.starts.length, 0, 'no run may start while the route is unconfigured');
  });

  await check('a wrong secret is 401 and starts nothing', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    const res = makeResponse();
    await startScheduledResearchHandler(cronRequest({ question: TOPIC }, 'wrong'), res);

    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, 'INVALID_CRON_SECRET');
    assert.equal(client.starts.length, 0);
  });

  await check('a missing header is 401, not a default allow', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    __setResearchClientForTests(fakeClient());
    __resetCronGuardForTests();

    const res = makeResponse();
    await startScheduledResearchHandler(makeRequest({ body: { question: TOPIC } }), res);
    assert.equal(res.statusCode, 401);
  });

  /* ── Starting ───────────────────────────────────────────────────────── */

  console.log('\nStarting a scheduled run');

  await check('a valid call starts one run and returns 202 with a status URL', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    const res = makeResponse();
    await startScheduledResearchHandler(cronRequest(), res);

    assert.equal(res.statusCode, 202);
    assert.equal(res.body.success, true);
    assert.equal(res.body.runId, 'frn-scheduled-1');
    assert.equal(res.body.state, 'queued');
    assert.equal(res.body.statusUrl, '/api/jobs/research-digest/frn-scheduled-1');
    assert.equal(res.body.handle, undefined, 'a scheduled run must not hand out an unusable handle');
    assert.equal(client.starts.length, 1);
    assert.equal(client.starts[0].depth, 'standard', 'depth defaults to standard');
  });

  await check('`topic` is accepted as an alias for `question`', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    const res = makeResponse();
    await startScheduledResearchHandler(cronRequest({ topic: TOPIC }), res);

    assert.equal(res.statusCode, 202);
    assert.equal(client.starts[0].question, TOPIC);
  });

  await check('a topic too short to research is refused before any run', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    const res = makeResponse();
    await startScheduledResearchHandler(cronRequest({ question: 'hi' }), res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'QUESTION_TOO_SHORT');
    assert.equal(client.starts.length, 0);
  });

  await check('an unknown depth falls back to standard rather than failing', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    const res = makeResponse();
    await startScheduledResearchHandler(cronRequest({ question: TOPIC, depth: 'maximum' }), res);
    assert.equal(res.statusCode, 202);
    assert.equal(client.starts[0].depth, 'standard');
  });

  /* ── The guard ──────────────────────────────────────────────────────── */

  console.log('\nThe thing that stops a minutely cron from spending money');

  await check('a repeated topic inside the window is refused, and no run starts', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES = '60';
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    const first = makeResponse();
    await startScheduledResearchHandler(cronRequest(), first);
    assert.equal(first.statusCode, 202);

    const second = makeResponse();
    await startScheduledResearchHandler(cronRequest(), second);

    assert.equal(second.statusCode, 429);
    assert.equal(second.body.error, 'CRON_TOO_FREQUENT');
    assert.ok(second.body.retryAfterSeconds > 0, 'the caller is told how long to wait');
    assert.equal(second.headers['Retry-After'], String(second.body.retryAfterSeconds));
    assert.equal(client.starts.length, 1, 'the second call must not start a second run');
  });

  await check('a different topic is not blocked by another topic\'s window', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES = '60';
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    await startScheduledResearchHandler(cronRequest({ question: TOPIC }), makeResponse());
    const other = makeResponse();
    await startScheduledResearchHandler(cronRequest({ question: 'What changed in the regional grid this month?' }), other);

    assert.equal(other.statusCode, 202);
    assert.equal(client.starts.length, 2);
  });

  await check('the same slot reuses one idempotency key, so a retry cannot double-start', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES = '60';
    const client = fakeClient();
    __setResearchClientForTests(client);
    __resetCronGuardForTests();

    await startScheduledResearchHandler(cronRequest({ question: TOPIC }), makeResponse());
    // Forgetting the guard simulates a fresh process (a spin-down), which is exactly
    // when a retry storm can arrive twice for the same scheduled slot.
    __resetCronGuardForTests();
    await startScheduledResearchHandler(cronRequest({ question: TOPIC }), makeResponse());

    assert.equal(client.starts.length, 2, 'two calls, two start attempts…');
    assert.equal(
      client.starts[0].idempotencyKey,
      client.starts[1].idempotencyKey,
      '…but the same key, so Render returns the run already going',
    );
    assert.match(String(client.starts[0].idempotencyKey), /^cron:[0-9a-f]{16}:\d+$/);
  });

  await check('a failed start releases its slot so the next attempt is not blocked', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES = '60';
    const failing = fakeClient({ failWith: new ResearchWorkflowError('RESEARCH_NOT_CONFIGURED', 'no RENDER_API_KEY', 501) });
    __setResearchClientForTests(failing);
    __resetCronGuardForTests();

    const first = makeResponse();
    await startScheduledResearchHandler(cronRequest(), first);
    assert.equal(first.statusCode, 501);
    assert.equal(first.body.error, 'RESEARCH_NOT_CONFIGURED');

    const retry = makeResponse();
    await startScheduledResearchHandler(cronRequest(), retry);
    assert.equal(retry.statusCode, 501, 'a retry is allowed through to the same honest failure');
    assert.equal(failing.starts.length, 2);
  });

  await check('the interval is configurable, and a bad value falls back to an hour', async () => {
    const { cronMinIntervalMinutes } = await import('../routes/jobs');
    process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES = '15';
    assert.equal(cronMinIntervalMinutes(), 15);
    process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES = 'not-a-number';
    assert.equal(cronMinIntervalMinutes(), 60);
    delete process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES;
    assert.equal(cronMinIntervalMinutes(), 60);
  });

  /* ── Reading a scheduled run back ───────────────────────────────────── */

  console.log('\nReading a scheduled run back');

  await check('the status route returns the report for a finished run', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    __setResearchClientForTests(fakeClient());

    const res = makeResponse();
    await getScheduledResearchHandler(
      makeRequest({ method: 'GET', headers: { 'x-cron-secret': CRON_SECRET }, params: { runId: 'frn-scheduled-1' } }),
      res,
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.state, 'succeeded');
    assert.match(res.body.report.markdown, /Scheduled report/);
    assert.equal(res.body.pollAfterMs, 0, 'a terminal run needs no more polling');
  });

  await check('the status route keeps polling advice while the run is working', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    __setResearchClientForTests(fakeClient({ status: { state: 'running', rawStatus: 'suspended', report: null } }));

    const res = makeResponse();
    await getScheduledResearchHandler(
      makeRequest({ method: 'GET', headers: { 'x-cron-secret': CRON_SECRET }, params: { runId: 'frn-scheduled-9' } }),
      res,
    );

    assert.equal(res.body.state, 'running');
    assert.ok(res.body.pollAfterMs > 0);
  });

  await check('the status route needs the cron secret too', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    __setResearchClientForTests(fakeClient());

    const res = makeResponse();
    await getScheduledResearchHandler(makeRequest({ method: 'GET', params: { runId: 'frn-scheduled-1' } }), res);
    assert.equal(res.statusCode, 401);
  });

  await check('an unknown run is a named 404, not a crash', async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    __setResearchClientForTests({
      ...fakeClient(),
      async status() {
        throw new ResearchWorkflowError('RESEARCH_RUN_NOT_FOUND', 'Render does not know that run.', 404);
      },
    });

    const res = makeResponse();
    await getScheduledResearchHandler(
      makeRequest({ method: 'GET', headers: { 'x-cron-secret': CRON_SECRET }, params: { runId: 'frn-missing' } }),
      res,
    );

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.error, 'RESEARCH_RUN_NOT_FOUND');
  });

  /* ── Clean up ───────────────────────────────────────────────────────── */

  __resetResearchClientForTests();
  delete process.env.CRON_SECRET;
  delete process.env.RESEARCH_CRON_MIN_INTERVAL_MINUTES;

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(error => {
  console.error('Test run crashed:', error);
  process.exitCode = 1;
});
