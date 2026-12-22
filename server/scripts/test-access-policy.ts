/**
 * Access policy + client-IP attribution — offline tests.
 *
 * These two middlewares are the whole answer to "anyone can spend the
 * deployment's provider budget", so each rule is pinned here:
 *
 *   · an anonymous caller cannot reach media generation or stored data;
 *   · an anonymous caller *can* chat, up to a daily allowance, and is told
 *     plainly when it runs out;
 *   · a signed-in caller is counted per account, not per address, so an office
 *     NAT does not make colleagues compete;
 *   · a rate-limit bucket cannot be chosen by the caller — an unsigned
 *     `X-Client-IP` is ignored, a signed one is honoured.
 *
 * No server is started: the middlewares are driven directly, which is also why
 * every case can assert on the response body the client would see.
 */

import assert from 'node:assert/strict';
import type { Request, Response } from 'express';

import {
  accessPolicyMiddleware,
  __resetAccessPolicyForTests,
  IDENTITY_REQUIRED_PREFIXES,
  METERED_PREFIXES,
} from '../middleware/access-policy';
import { signClientIp, resolveClientIp } from '../middleware/client-ip';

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

const SECRET = 'test-service-key';

function makeRequest(options: {
  path: string;
  headers?: Record<string, string>;
  ip?: string;
  uid?: string;
}): Request {
  const headers = options.headers ?? {};
  return {
    path: options.path,
    originalUrl: `/api${options.path}`,
    requestId: 'test-request',
    headers,
    ip: options.ip ?? '203.0.113.9',
    socket: { remoteAddress: options.ip ?? '203.0.113.9' },
    verifiedUserId: options.uid,
  } as unknown as Request;
}

interface Captured {
  status?: number;
  body?: any;
  headers: Record<string, string>;
  next: boolean;
}

function makeResponse(): { res: Response; captured: Captured } {
  const captured: Captured = { headers: {}, next: false };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
    setHeader(name: string, value: string) {
      captured.headers[name.toLowerCase()] = value;
    },
  } as unknown as Response;
  return { res, captured };
}

async function run(
  middleware: ReturnType<typeof accessPolicyMiddleware>,
  req: Request,
): Promise<Captured> {
  const { res, captured } = makeResponse();
  await new Promise<void>(resolve => {
    middleware(req, res, () => {
      captured.next = true;
      resolve();
    });
    // A refusal never calls next(); resolve on the next tick so assertions run.
    setImmediate(resolve);
  });
  return captured;
}

async function main() {
  process.env.SOHAM_API_KEY = SECRET;

  console.log('\nAnonymous callers: identity-only routes are refused');

  const policy = accessPolicyMiddleware({ anonymousDaily: 3, perUserPerMinute: 3 });

  for (const path of ['/image/generate', '/voice/tts', '/voice/transcribe', '/memory/extract', '/documents', '/agent/model', '/ai/pdf-analyzer', '/ai/image-solver']) {
    await check(`anonymous POST ${path} → 401 AUTH_REQUIRED`, async () => {
      __resetAccessPolicyForTests();
      const result = await run(policy, makeRequest({ path }));
      assert.equal(result.next, false, 'must not reach the handler');
      assert.equal(result.status, 401);
      assert.equal(result.body?.code, 'AUTH_REQUIRED');
      assert.match(String(result.body?.message), /sign in/i);
    });
  }

  console.log('\nAnonymous callers: the chat experience stays open, then stops');

  await check('anonymous chat is allowed', async () => {
    __resetAccessPolicyForTests();
    const result = await run(policy, makeRequest({ path: '/chat/stream' }));
    assert.equal(result.next, true);
  });

  await check('anonymous AI tools are allowed', async () => {
    __resetAccessPolicyForTests();
    const result = await run(policy, makeRequest({ path: '/ai/search' }));
    assert.equal(result.next, true);
  });

  await check('the third anonymous request is the last one allowed', async () => {
    __resetAccessPolicyForTests();
    for (let i = 0; i < 3; i++) {
      const ok = await run(policy, makeRequest({ path: '/chat' }));
      assert.equal(ok.next, true, `request ${i + 1} should have been allowed`);
    }
    const refused = await run(policy, makeRequest({ path: '/chat' }));
    assert.equal(refused.next, false);
    assert.equal(refused.status, 429);
    assert.equal(refused.body?.code, 'ANONYMOUS_QUOTA_EXHAUSTED');
    assert.match(String(refused.body?.message), /allowance/i);
    assert.ok(refused.headers['retry-after'], 'a 429 must say when to retry');
  });

  await check('health probes are not metered', async () => {
    __resetAccessPolicyForTests();
    for (let i = 0; i < 10; i++) {
      const result = await run(policy, makeRequest({ path: '/health' }));
      assert.equal(result.next, true);
    }
  });

  console.log('\nSigned-in callers: per account, not per address');

  await check('a verified user may generate images', async () => {
    __resetAccessPolicyForTests();
    const result = await run(policy, makeRequest({ path: '/image/generate', uid: 'uid-1' }));
    assert.equal(result.next, true);
  });

  await check('two accounts behind one address do not share an allowance', async () => {
    __resetAccessPolicyForTests();
    const shared = '198.51.100.4';
    for (let i = 0; i < 3; i++) {
      await run(policy, makeRequest({ path: '/chat', uid: 'uid-a', ip: shared }));
      await run(policy, makeRequest({ path: '/chat', uid: 'uid-b', ip: shared }));
    }
    const a = await run(policy, makeRequest({ path: '/chat', uid: 'uid-a', ip: shared }));
    const b = await run(policy, makeRequest({ path: '/chat', uid: 'uid-b', ip: shared }));
    assert.equal(a.status, 429, 'per-user limit should bite on the 4th');
    assert.equal(b.status, 429);
    assert.equal(a.body?.code, 'USER_RATE_LIMITED');
  });

  await check('a signed-in user is not charged the anonymous allowance', async () => {
    __resetAccessPolicyForTests();
    for (let i = 0; i < 3; i++) await run(policy, makeRequest({ path: '/chat', ip: '198.51.100.9' }));
    const refusal = await run(policy, makeRequest({ path: '/chat', ip: '198.51.100.9' }));
    assert.equal(refusal.status, 429, 'the IP is exhausted anonymously');
    const signedIn = await run(policy, makeRequest({ path: '/chat', ip: '198.51.100.9', uid: 'uid-c' }));
    assert.equal(signedIn.next, true, 'signing in must lift the anonymous cap');
  });

  console.log('\nThe bucket cannot be chosen by the caller');

  await check('an unsigned X-Client-IP is ignored', async () => {
    __resetAccessPolicyForTests();
    await run(policy, makeRequest({ path: '/chat', ip: '203.0.113.50' }));
    await run(policy, makeRequest({ path: '/chat', ip: '203.0.113.50' }));
    await run(policy, makeRequest({ path: '/chat', ip: '203.0.113.50' }));
    const forged = await run(
      policy,
      makeRequest({ path: '/chat', ip: '203.0.113.50', headers: { 'x-client-ip': '1.2.3.4' } }),
    );
    assert.equal(forged.status, 429, 'an unsigned header must not buy a new bucket');
  });

  await check('a signed X-Client-IP is honoured', async () => {
    __resetAccessPolicyForTests();
    const ip = '203.0.113.60';
    const other = '203.0.113.61';
    const signed = { 'x-client-ip': other, 'x-client-ip-sig': signClientIp(other, SECRET) };
    for (let i = 0; i < 3; i++) await run(policy, makeRequest({ path: '/chat', ip }));
    const refused = await run(policy, makeRequest({ path: '/chat', ip }));
    assert.equal(refused.status, 429);
    const different = await run(policy, makeRequest({ path: '/chat', ip, headers: signed }));
    assert.equal(different.next, true, 'a different signed client has its own allowance');
  });

  await check('a forged signature falls back to the socket address', () => {
    const req = makeRequest({
      path: '/chat',
      ip: '203.0.113.70',
      headers: { 'x-client-ip': '1.2.3.4', 'x-client-ip-sig': 'deadbeef' },
    });
    assert.equal(resolveClientIp(req), '203.0.113.70');
  });

  await check('a signed address over 64 characters is refused', () => {
    const long = '1'.repeat(65);
    const req = makeRequest({
      path: '/chat',
      ip: '203.0.113.71',
      headers: { 'x-client-ip': long, 'x-client-ip-sig': signClientIp(long, SECRET) },
    });
    assert.equal(resolveClientIp(req), '203.0.113.71');
  });

  console.log('\nThe opt-out stays opt-in');

  await check('allowAnonymousPaid restores the old behaviour for self-hosting', async () => {
    __resetAccessPolicyForTests();
    const permissive = accessPolicyMiddleware({ allowAnonymousPaid: true, anonymousDaily: 0 });
    const result = await run(permissive, makeRequest({ path: '/image/generate' }));
    assert.equal(result.next, true);
  });

  await check('the route lists are the ones the shared policy describes', () => {
    assert.ok(IDENTITY_REQUIRED_PREFIXES.includes('/image'));
    assert.ok(IDENTITY_REQUIRED_PREFIXES.includes('/ai/pdf-analyzer'));
    assert.ok(METERED_PREFIXES.includes('/chat'));
    assert.ok(!METERED_PREFIXES.includes('/health'), 'health must not consume the allowance');
  });

  console.log(failures === 0 ? '\nAccess policy: all checks passed' : `\nAccess policy: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch(error => {
  console.error(error);
  process.exit(1);
});
