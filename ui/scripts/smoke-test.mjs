#!/usr/bin/env node
/**
 * Smoke test for a running SOHAM instance.
 * ─────────────────────────────────────────────────────────────────────────────
 * The unit tests prove individual modules behave. This proves the assembled app
 * does: the pages render, the security headers are actually attached to real
 * responses, and the API surface answers the way the client expects.
 *
 * Deliberately shallow and dependency-free — a smoke test that needs a browser
 * is one that gets skipped. Everything here is a fetch and a few assertions.
 *
 *   node scripts/smoke-test.mjs                       # against localhost:3000
 *   BASE_URL=https://soham-ai.vercel.app node scripts/smoke-test.mjs
 *
 * Exits non-zero on the first failure so CI stops at the cause.
 */

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const TIMEOUT_MS = 20_000;

let failures = 0;
let checks = 0;

async function get(path, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(`${BASE}${path}`, {
      ...init,
      signal: controller.signal,
      redirect: 'manual',
    });
  } finally {
    clearTimeout(timer);
  }
}

async function check(label, fn) {
  checks += 1;
  try {
    const detail = await fn();
    console.log(`PASS  ${label}${detail ? `  (${detail})` : ''}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${label}\n      ${error.message}`);
  }
}

const expectStatus = (res, allowed) => {
  if (!allowed.includes(res.status)) {
    throw new Error(`expected status ${allowed.join('/')}, got ${res.status}`);
  }
  return res;
};

// ── Pages ─────────────────────────────────────────────────────────────────────
// Public routes only: the chat screen sits behind auth and would redirect.
const pages = [
  ['/', 'landing'],
  ['/login', 'sign-in'],
  ['/privacy', 'privacy policy'],
  ['/terms', 'terms'],
  ['/features', 'features'],
];

for (const [path, label] of pages) {
  await check(`page ${path}`, async () => {
    const res = await get(path);
    // 200, or a redirect for a route that moved. A 5xx is always a failure.
    expectStatus(res, [200, 301, 302, 307, 308]);
    if (res.status === 200) {
      const html = await res.text();
      if (html.length < 500) throw new Error('suspiciously small response');
      if (!/<html[\s>]/i.test(html)) throw new Error('response is not HTML');
      return `${label}, ${(html.length / 1024).toFixed(0)} kB`;
    }
    return `redirect ${res.status}`;
  });
}

// ── Security headers ──────────────────────────────────────────────────────────
// These are set in src/middleware.ts. A refactor that drops the matcher would
// silently remove them from the whole site, and nothing else would notice.
await check('security headers on a page', async () => {
  const res = await get('/login');
  const required = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': null, // any non-empty value
    'x-frame-options': null,
    'content-security-policy': null,
  };
  const missing = [];
  for (const [header, expected] of Object.entries(required)) {
    const actual = res.headers.get(header);
    if (!actual) missing.push(header);
    else if (expected && actual !== expected) missing.push(`${header}="${actual}"`);
  }
  if (missing.length) throw new Error(`missing/incorrect: ${missing.join(', ')}`);

  // The FCM worker pulls Firebase's SDK from gstatic; without this source the
  // worker fails to load and push silently stops working.
  const csp = res.headers.get('content-security-policy') ?? '';
  if (!csp.includes('www.gstatic.com')) {
    throw new Error('CSP does not allow www.gstatic.com (FCM worker will fail)');
  }

  /*
   * Generated pictures are served from the generator's own host, not from us.
   * When `img-src` does not list it, the policy silently blocks every image the
   * app produces — the only symptom is a wall of console violations, which is
   * how this was found.
   */
  const imgSrc = /img-src([^;]*)/.exec(csp)?.[1] ?? '';
  if (!imgSrc.includes('image.pollinations.ai')) {
    throw new Error('CSP img-src does not allow image.pollinations.ai (generated images will not render)');
  }
  return 'CSP, nosniff, frame-options present';
});

await check('service worker is served and is JavaScript', async () => {
  const res = await get('/firebase-messaging-sw.js');
  expectStatus(res, [200]);
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('javascript')) throw new Error(`wrong content-type: ${type}`);
  const body = await res.text();
  if (body.length < 100) throw new Error('worker body is empty');
  // The worker must not be rate-limited (middleware excludes it); a 429 here
  // would mean a device can silently lose push.
  if (res.headers.get('x-ratelimit-limit')) {
    throw new Error('service worker is being rate limited by middleware');
  }
  return `${(body.length / 1024).toFixed(1)} kB`;
});

// ── API ───────────────────────────────────────────────────────────────────────
await check('health endpoint reports its own state', async () => {
  const res = await get('/api/health');
  /*
   * 200 when the Express backend is reachable, 503 when it is not. Both are the
   * route working correctly — CI has no backend, so requiring 200 would either
   * fail every run or force the endpoint to lie about its dependency.
   *
   * What is asserted instead: the route answers, and the body says which half
   * of the system is down. A 500, or a body missing `status`, means the route
   * itself broke.
   */
  expectStatus(res, [200, 503]);
  const body = await res.json();
  if (!body.status) throw new Error('health body has no status field');
  if (res.status === 503 && body.status !== 'degraded') {
    throw new Error(`503 but status="${body.status}"`);
  }
  if (res.status === 200 && body.status !== 'ok') {
    throw new Error(`200 but status="${body.status}"`);
  }
  return `${body.status} (backend ${body.backend ?? 'unknown'})`;
});

await check('push relay rejects malformed JSON', async () => {
  const res = await get('/api/push/relay', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: 'not json',
  });
  expectStatus(res, [400]);
  return '400 as expected';
});

await check('play-video rejects an empty query', async () => {
  const res = await get('/api/ai/play-video', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({query: '   '}),
  });
  expectStatus(res, [400]);
  return '400 as expected';
});

// ── Robots / sitemap ──────────────────────────────────────────────────────────
await check('robots.txt is text', async () => {
  const res = await get('/robots.txt');
  expectStatus(res, [200]);
  const body = await res.text();
  if (!/user-agent/i.test(body)) throw new Error('robots.txt has no user-agent rule');
  return 'well formed';
});

await check('sitemap.xml is served', async () => {
  const res = await get('/sitemap.xml');
  expectStatus(res, [200]);
  const body = await res.text();
  if (!/<urlset|<sitemapindex/i.test(body)) throw new Error('not a sitemap document');
  return `${(body.match(/<url>/g) ?? []).length} urls`;
});

// ── Result ────────────────────────────────────────────────────────────────────
console.log('');
if (failures === 0) {
  console.log(`ALL PASS  (${checks} checks against ${BASE})`);
  process.exit(0);
}
console.log(`${failures} of ${checks} checks FAILED against ${BASE}`);
process.exit(1);
