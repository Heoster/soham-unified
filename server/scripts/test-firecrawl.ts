/**
 * Firecrawl API-version negotiation.
 *
 * Why this exists: on 2026-12-21 every scrape in production answered
 *
 *     {"msg":"[YouTubePlay] Firecrawl failed","error":"Firecrawl HTTP 410"}
 *
 * 410 Gone means the *endpoint* is retired — `/v1/scrape` no longer served. The
 * three call sites had each hard-coded that URL, so the fallback reader was dead
 * and every "play X" failed (Jina was timing out too). The fix is one client
 * that tries the current version, falls back to the older one, and remembers
 * which answered.
 *
 * These checks stub the network: the point is the negotiation, not Firecrawl.
 */

import assert from 'node:assert/strict';

const originalFetch = globalThis.fetch;
const savedKey = process.env.FIRECRAWL_API_KEY;
const savedVersion = process.env.FIRECRAWL_API_VERSION;

interface Call {
  url: string;
  body: any;
}

function stubFetch(handler: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return calls;
}

const markdownPage = 'x'.repeat(200); // long enough to count as real content

function page(): Response {
  return Response.json({ success: true, data: { markdown: markdownPage } });
}

async function run(): Promise<void> {
  const { firecrawlScrape, __resetFirecrawlVersionForTests } = await import('../tools/firecrawl');

  // ── No key: nothing is attempted ──────────────────────────────────────────
  delete process.env.FIRECRAWL_API_KEY;
  __resetFirecrawlVersionForTests();
  {
    const calls = stubFetch(() => page());
    const result = await firecrawlScrape('https://example.com');
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /FIRECRAWL_API_KEY/);
    assert.equal(calls.length, 0, 'no key means no request');
  }
  console.log('✓ an unconfigured key makes no request');

  process.env.FIRECRAWL_API_KEY = 'fc-test-key';

  // ── v2 works: one call, no v1 ──────────────────────────────────────────────
  __resetFirecrawlVersionForTests();
  {
    const calls = stubFetch(call => {
      assert.match(call.url, /\/v2\/scrape$/, 'the current version is tried first');
      return page();
    });
    const result = await firecrawlScrape('https://example.com');
    assert.equal(result.ok, true);
    assert.equal(result.version, '2');
    assert.equal(calls.length, 1);
  }
  console.log('✓ the current version is tried first');

  // ── v2 retired (410): fall back to v1, and remember it ────────────────────
  __resetFirecrawlVersionForTests();
  {
    const calls = stubFetch(call =>
      call.url.includes('/v2/') ? new Response('gone', { status: 410 }) : page(),
    );
    const first = await firecrawlScrape('https://example.com');
    assert.equal(first.ok, true);
    assert.equal(first.version, '1', 'the older version answered');
    assert.equal(calls.length, 2, 'v2 then v1');
    assert.match(calls[0].url, /\/v2\//);
    assert.match(calls[1].url, /\/v1\//);

    // Second call goes straight to the version that works.
    const second = await firecrawlScrape('https://example.com');
    assert.equal(second.ok, true);
    assert.equal(calls.length, 3, 'one request, not two');
    assert.match(calls[2].url, /\/v1\//, 'the working version is remembered');
  }
  console.log('✓ 410 on the current version falls back and is remembered');

  // ── Both versions retired: a clear failure, never a throw ─────────────────
  __resetFirecrawlVersionForTests();
  {
    const calls = stubFetch(() => new Response('gone', { status: 410 }));
    const result = await firecrawlScrape('https://example.com');
    assert.equal(result.ok, false);
    assert.equal(result.markdown, '');
    assert.match(result.error ?? '', /410/, 'the status is reported');
    assert.equal(calls.length, 2, 'both versions were tried');
  }
  console.log('✓ every version retired is reported, not thrown');

  // ── 401 is about the key, so the version is not retried ───────────────────
  __resetFirecrawlVersionForTests();
  {
    const calls = stubFetch(() => new Response('nope', { status: 401 }));
    const result = await firecrawlScrape('https://example.com');
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /401/);
    assert.equal(calls.length, 1, 'a key problem is not a version problem');
  }
  console.log('✓ a key/plan error does not trigger version negotiation');

  // ── An answered-but-empty page is a failure with its own message ──────────
  __resetFirecrawlVersionForTests();
  {
    stubFetch(() => Response.json({ success: true, data: { markdown: '' } }));
    const result = await firecrawlScrape('https://example.com');
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /empty page/);
  }
  console.log('✓ an empty page is reported as such');

  // ── The request carries what the caller asked for ─────────────────────────
  __resetFirecrawlVersionForTests();
  {
    const calls = stubFetch(() => page());
    await firecrawlScrape('https://www.youtube.com/results?search_query=x', {
      onlyMainContent: false,
      timeoutMs: 12_000,
    });
    assert.equal(calls[0].body.url, 'https://www.youtube.com/results?search_query=x');
    assert.equal(calls[0].body.onlyMainContent, false, 'the search page needs the whole document');
    assert.deepEqual(calls[0].body.formats, ['markdown']);
    assert.equal(calls[0].body.timeout, 12_000);
  }
  console.log('✓ the caller’s options reach the request');

  // ── Pinning skips negotiation ─────────────────────────────────────────────
  __resetFirecrawlVersionForTests();
  {
    process.env.FIRECRAWL_API_VERSION = '1';
    const calls = stubFetch(call => {
      assert.match(call.url, /\/v1\/scrape$/, 'the pinned version is used directly');
      return page();
    });
    const result = await firecrawlScrape('https://example.com');
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    delete process.env.FIRECRAWL_API_VERSION;
  }
  console.log('✓ FIRECRAWL_API_VERSION pins a version');

  console.log('\nFirecrawl checks passed ✔');
}

run()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
    if (savedKey === undefined) delete process.env.FIRECRAWL_API_KEY;
    else process.env.FIRECRAWL_API_KEY = savedKey;
    if (savedVersion === undefined) delete process.env.FIRECRAWL_API_VERSION;
    else process.env.FIRECRAWL_API_VERSION = savedVersion;
  });
