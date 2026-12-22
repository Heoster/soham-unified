import { assert, assertEqual, assertRejects, suite, test } from './harness';
import { ResearchError } from '../errors';
import { backendConfigFromEnv, createDeps, DEFAULT_BACKEND_URL, type BackendConfig } from '../backend';

const CONFIG: BackendConfig = {
  baseUrl: 'https://backend.test',
  apiKey: 'test-key-not-real',
  serviceToken: 'test-service-token-not-real',
  timeouts: { modelMs: 5_000, searchMs: 5_000, readMs: 5_000 },
};

/** One canned response, recording what was asked. */
function stub(response: { status: number; body: string }) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({
      url,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: JSON.parse(String(init?.body ?? '{}')),
    });
    return new Response(response.body, { status: response.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  return { fetchImpl, calls, deps: createDeps(CONFIG, { fetchImpl, log: () => {} }) };
}

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return 'NO_ERROR';
  } catch (error) {
    return error instanceof ResearchError ? error.code : `UNEXPECTED:${String(error)}`;
  }
}

suite('backend: configuration');

test('the default backend is used when nothing is set', () => {
  const config = backendConfigFromEnv({});
  assertEqual(config.baseUrl, DEFAULT_BACKEND_URL, 'a fresh deploy needs one variable at most');
});

test('a trailing slash is stripped so paths do not double up', () => {
  const config = backendConfigFromEnv({ SOHAM_BACKEND_URL: 'https://example.com/' });
  assertEqual(config.baseUrl, 'https://example.com', 'trailing slash removed');
});

test('a malformed URL is rejected at construction', () => {
  try {
    backendConfigFromEnv({ SOHAM_BACKEND_URL: 'backend.example.com' });
    throw new Error('expected a rejection');
  } catch (error) {
    assert(String((error as Error).message).includes('absolute http'), 'the message says what is wrong');
  }
});

test('absent secrets are simply absent, not empty strings', () => {
  const config = backendConfigFromEnv({});
  assertEqual(config.apiKey, undefined, 'no key, no header');
});

suite('backend: model calls');

test('a successful model call returns the text and sends both credentials', async () => {
  const { deps, calls } = stub({ status: 200, body: JSON.stringify({ success: true, text: 'hello', modelUsed: 'test-model' }) });
  const result = await deps.model('a prompt', { system: 'be terse', maxTokens: 256, temperature: 0.1 });

  assertEqual(result.text, 'hello', 'the completion is returned');
  assertEqual(calls[0].url, 'https://backend.test/api/agent/model', 'the documented path is used');
  assertEqual(calls[0].headers.authorization, 'Bearer test-key-not-real', 'the API key is sent as a bearer token');
  assertEqual(calls[0].headers['x-workflow-token'], 'test-service-token-not-real', 'the service token identifies the caller');
  assertEqual(calls[0].body.maxTokens, 256, 'generation options are forwarded');
});

test('a 5xx is retryable', async () => {
  const { deps } = stub({ status: 502, body: JSON.stringify({ success: false, error: 'MODEL_FAILED', message: 'upstream died' }) });
  const code = await codeOf(() => deps.model('p'));
  assertEqual(code, 'BACKEND_UNAVAILABLE', 'a server error is worth retrying');
});

test('a 4xx is not retryable', async () => {
  const { deps } = stub({ status: 400, body: JSON.stringify({ success: false, error: 'MISSING_PROMPT' }) });
  const code = await codeOf(() => deps.model('p'));
  assertEqual(code, 'BACKEND_REJECTED', 'a bad request will not improve on retry');
});

test('a rejection names the backend error code', async () => {
  const { deps } = stub({ status: 400, body: JSON.stringify({ success: false, error: 'MISSING_PROMPT', message: 'prompt is required' }) });
  await assertRejects(() => deps.model('p'), /MISSING_PROMPT/, 'the caller can see which code the backend returned');
});

test('a non-JSON body is a transport failure, not a silent empty answer', async () => {
  const { deps } = stub({ status: 200, body: '<html>gateway</html>' });
  const code = await codeOf(() => deps.model('p'));
  assertEqual(code, 'BACKEND_UNAVAILABLE', 'garbage is retryable');
});

test('an empty completion is a model failure', async () => {
  const { deps } = stub({ status: 200, body: JSON.stringify({ success: true, text: '   ' }) });
  const code = await codeOf(() => deps.model('p'));
  assertEqual(code, 'MODEL_FAILED', 'empty output is an error, not an answer');
});

suite('backend: search and read');

test('search asks for sources only and drops non-http results', async () => {
  const { deps, calls } = stub({
    status: 200,
    body: JSON.stringify({
      success: true,
      sources: [
        { title: 'A', url: 'https://a.example/page', snippet: 'snippet', source: 'brave' },
        { title: 'Bad', url: 'javascript:alert(1)' },
      ],
    }),
  });

  const hits = await deps.search('a query', 5);
  assertEqual(hits.length, 1, 'only the http source survives');
  assertEqual(hits[0].provider, 'brave', 'the provider is carried through');
  assertEqual(calls[0].body.sourcesOnly, true, 'synthesis is skipped: this service writes its own answer');
});

test('a readable page comes back with its text and reader', async () => {
  const { deps } = stub({
    status: 200,
    body: JSON.stringify({ success: true, url: 'https://a.example/page', title: 'A page', text: 'Body text here.', via: 'jina' }),
  });

  const page = await deps.readPage('https://a.example/page');
  assertEqual(page.text, 'Body text here.', 'the body is returned');
  assertEqual(page.via, 'jina', 'the reader is recorded for the citation');
  assertEqual(page.error, undefined, 'a successful read has no error');
});

test('a page with no text is marked failed so it is not extracted from', async () => {
  const { deps } = stub({ status: 200, body: JSON.stringify({ success: true, url: 'https://a.example/page', text: '' }) });
  const page = await deps.readPage('https://a.example/page');
  assertEqual(page.error, 'the reader returned no text', 'an empty read is an error, not an empty page');
});
