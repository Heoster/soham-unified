/**
 * The proxy's contract.
 *
 * Every assertion here protects something a proxy can plausibly get wrong, and
 * that would be invisible until a user hit it: a streamed answer that arrives
 * all at once, an upload that loses its boundary, a 403 flattened into a 200, or
 * the application key leaking to the browser.
 */

import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET, POST } from '@/app/api/soham/[...path]/route';

const upstream = vi.fn();

beforeEach(() => {
  upstream.mockReset();
  upstream.mockResolvedValue(
    new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', upstream);
  vi.stubEnv('SOHAM_API_KEY', 'server-only-key');
  vi.stubEnv('SERVER_URL', 'https://backend.test');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function call(method: 'GET' | 'POST', path: string[], init: RequestInit = {}) {
  const request = new NextRequest(`https://app.test/api/soham/${path.join('/')}`, {
    method,
    ...init,
  });
  return method === 'GET'
    ? GET(request, { params: { path } })
    : POST(request, { params: { path } });
}

/** Headers actually sent upstream, lower-cased. */
function upstreamHeaders(): Record<string, string> {
  const init = upstream.mock.calls[0][1] as RequestInit;
  return Object.fromEntries(new Headers(init.headers).entries());
}

describe('identity forwarding', () => {
  it('forwards the user token unchanged', async () => {
    await call('POST', ['chat', 'stream'], {
      headers: { 'X-User-Token': 'the-users-id-token' },
    });

    expect(upstreamHeaders()['x-user-token']).toBe('the-users-id-token');
  });

  it('adds the application key server-side', async () => {
    await call('POST', ['chat'], { headers: { 'X-User-Token': 't' } });

    expect(upstreamHeaders().authorization).toBe('Bearer server-only-key');
  });

  it('never returns the application key to the browser', async () => {
    const response = await call('POST', ['chat'], { headers: { 'X-User-Token': 't' } });

    expect(response.headers.get('authorization')).toBeNull();
    expect(await response.text()).not.toContain('server-only-key');
  });

  it('sends no user token when the browser sent none', async () => {
    // Anonymous chat: the backend must see a genuinely unauthenticated request.
    await call('POST', ['chat']);

    expect(upstreamHeaders()['x-user-token']).toBeUndefined();
  });

  it('does not copy the browser Authorization header upstream', async () => {
    /*
     * The browser has no business holding the API key, and if it did send one
     * the server-side value must win — otherwise a caller could substitute
     * their own key and authenticate as the application.
     */
    await call('POST', ['chat'], { headers: { Authorization: 'Bearer attacker-key' } });

    expect(upstreamHeaders().authorization).toBe('Bearer server-only-key');
  });

  it('forwards only named headers, not the whole browser request', async () => {
    await call('POST', ['chat'], {
      headers: {
        'X-User-Token': 't',
        Cookie: 'session=secret',
        Referer: 'https://app.test/chat',
        'X-Forwarded-For': '1.2.3.4',
      },
    });

    const sent = upstreamHeaders();
    expect(sent.cookie).toBeUndefined();
    expect(sent.referer).toBeUndefined();
    expect(sent['x-forwarded-for']).toBeUndefined();
  });
});

describe('status and body passthrough', () => {
  it('preserves 401', async () => {
    upstream.mockResolvedValue(
      new Response(JSON.stringify({ error: 'USER_AUTH_REQUIRED' }), { status: 401 }),
    );

    const response = await call('POST', ['chat'], { headers: { 'X-User-Token': 't' } });

    expect(response.status).toBe(401);
  });

  it('preserves 403', async () => {
    upstream.mockResolvedValue(
      new Response(JSON.stringify({ error: 'USER_ID_MISMATCH' }), { status: 403 }),
    );

    const response = await call('GET', ['documents'], { headers: { 'X-User-Token': 't' } });

    expect(response.status).toBe(403);
  });

  it('preserves the error body so the client can read the code', async () => {
    upstream.mockResolvedValue(
      new Response(JSON.stringify({ error: 'SHARED_KNOWLEDGE_QUARANTINED' }), { status: 403 }),
    );

    const response = await call('GET', ['knowledge']);

    expect(await response.json()).toMatchObject({ error: 'SHARED_KNOWLEDGE_QUARANTINED' });
  });

  it('returns the body as a stream rather than buffering it', async () => {
    /*
     * Buffering is what made the old proxy break SSE: calling `.json()` waits
     * for the whole answer, so the chat sits blank until the model finishes.
     * A streamed body must be passed through as the same stream.
     */
    let pushed = false;
    const body = new ReadableStream({
      pull(controller) {
        if (pushed) {
          controller.close();
          return;
        }
        pushed = true;
        controller.enqueue(new TextEncoder().encode('data: {"token":"He"}\n\n'));
      },
    });
    upstream.mockResolvedValue(
      new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );

    const response = await call('POST', ['chat', 'stream'], {
      headers: { 'X-User-Token': 't' },
    });

    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('He');
  });

  it('disables buffering hints on an event stream', async () => {
    upstream.mockResolvedValue(
      new Response('data: {}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );

    const response = await call('POST', ['chat', 'stream'], { headers: { 'X-User-Token': 't' } });

    // Without these a CDN or proxy can hold the stream until it ends.
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('marks every response uncacheable', async () => {
    const response = await call('GET', ['documents'], { headers: { 'X-User-Token': 't' } });

    expect(response.headers.get('cache-control')).toContain('no-store');
  });
});

describe('uploads', () => {
  it('keeps the multipart boundary', async () => {
    /*
     * Rewriting `Content-Type` without the boundary makes the backend parse an
     * empty form and reject the upload, or worse, accept a file named nothing.
     */
    const form = new FormData();
    form.append('file', new Blob(['pdf bytes']), 'report.pdf');

    const response = await call('POST', ['documents', 'upload'], {
      body: form,
      headers: { 'X-User-Token': 't' },
    });

    expect(response.status).toBe(200);
    expect(upstreamHeaders()['content-type']).toMatch(/multipart\/form-data; boundary=.+/);
  });

  it('forwards the file bytes', async () => {
    const form = new FormData();
    form.append('file', new Blob(['%PDF-1.4 content']), 'report.pdf');

    await call('POST', ['documents', 'upload'], { body: form, headers: { 'X-User-Token': 't' } });

    /*
     * The body is a stream now, not a buffered ArrayBuffer: the proxy passes the
     * upload through while counting it, so a caller cannot make the function hold
     * an unbounded body in memory. Read it back to prove the bytes survive.
     */
    const sent = (upstream.mock.calls[0][1] as RequestInit).body as ReadableStream<Uint8Array>;
    const text = await new Response(sent).text();
    expect(text).toContain('%PDF-1.4');
  });
});

describe('routing', () => {
  it('builds the upstream path under /api', async () => {
    await call('POST', ['chat', 'stream']);

    expect(String(upstream.mock.calls[0][0])).toBe('https://backend.test/api/chat/stream');
  });

  it('preserves the query string', async () => {
    const request = new NextRequest('https://app.test/api/soham/documents?userId=abc', {
      method: 'GET',
      headers: { 'X-User-Token': 't' },
    });
    await GET(request, { params: { path: ['documents'] } });

    expect(String(upstream.mock.calls[0][0])).toContain('userId=abc');
  });

  it('sends no body on a GET', async () => {
    await call('GET', ['documents'], { headers: { 'X-User-Token': 't' } });

    expect((upstream.mock.calls[0][1] as RequestInit).body).toBeUndefined();
  });
});

describe('access policy at the edge', () => {
  it('refuses an anonymous call to a paid route without forwarding it', async () => {
    const response = await call('POST', ['image', 'generate']);

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: 'AUTH_REQUIRED' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('refuses anonymous voice, documents, memory and the private agent surface', async () => {
    for (const path of [['voice', 'tts'], ['documents'], ['memory', 'extract'], ['agent', 'model'], ['ai', 'pdf-analyzer']]) {
      upstream.mockClear();
      const response = await call('POST', path);
      expect(response.status, path.join('/')).toBe(401);
      expect(upstream, path.join('/')).not.toHaveBeenCalled();
    }
  });

  it('still lets an anonymous visitor chat', async () => {
    const response = await call('POST', ['chat', 'stream']);

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalled();
  });

  it('forwards a signed-in caller to the paid route', async () => {
    const response = await call('POST', ['image', 'generate'], { headers: { 'X-User-Token': 't' } });

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalled();
  });
});

describe('request bodies are bounded', () => {
  it('rejects a declared body over the 1 MB default before forwarding', async () => {
    const response = await call('POST', ['chat'], {
      headers: { 'Content-Length': String(5_000_000), 'X-User-Token': 't' },
    });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: 'PAYLOAD_TOO_LARGE' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('allows a large body on the routes that legitimately take files', async () => {
    const response = await call('POST', ['ai', 'pdf-analyzer'], {
      headers: { 'Content-Length': String(5_000_000), 'X-User-Token': 't' },
    });

    expect(response.status).toBe(200);
  });

  it('cuts the stream off when the body exceeds the cap without saying so', async () => {
    /*
     * `Content-Length` is optional and a client can understate it, so the cap has
     * to be enforced on the bytes. The upstream mock reads the body for real here.
     */
    upstream.mockImplementation(async (_url: string, init: RequestInit) => {
      await new Response(init.body as ReadableStream).arrayBuffer();
      return new Response('{}', { status: 200 });
    });

    const chunk = new Uint8Array(400_000).fill(65);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 3) {
          controller.close();
          return;
        }
        sent++;
        controller.enqueue(chunk);
      },
    });

    const response = await call('POST', ['chat'], {
      method: 'POST',
      body,
      headers: { 'X-User-Token': 't' },
      // @ts-expect-error — a streamed body needs duplex in Node.
      duplex: 'half',
    });

    // 1.2 MB against a 1 MB cap: the proxy answers 502 rather than passing it on.
    expect(response.status).toBe(502);
  });
});

describe('client address attribution', () => {
  it('signs the client address so the backend can meter the real caller', async () => {
    const { createHmac } = await import('node:crypto');

    await call('POST', ['chat'], { headers: { 'x-real-ip': '203.0.113.42' } });

    const headers = upstreamHeaders();
    expect(headers['x-client-ip']).toBe('203.0.113.42');
    expect(headers['x-client-ip-sig']).toBe(
      createHmac('sha256', 'server-only-key').update('203.0.113.42').digest('hex'),
    );
  });

  it('does not invent an address it does not have', async () => {
    await call('POST', ['chat']);

    const headers = upstreamHeaders();
    expect(headers['x-client-ip']).toBeUndefined();
    expect(headers['x-client-ip-sig']).toBeUndefined();
  });
});

describe('failures', () => {
  it('reports a missing API key as misconfiguration, not a user error', async () => {
    vi.stubEnv('SOHAM_API_KEY', '');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await call('POST', ['chat']);

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: 'PROXY_NOT_CONFIGURED' });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('turns an unreachable backend into a 502', async () => {
    upstream.mockRejectedValue(new Error('fetch failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await call('POST', ['chat']);

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: 'UPSTREAM_UNAVAILABLE' });
  });

  it('does not log tokens, keys or prompts on failure', async () => {
    /*
     * The one place a token most easily escapes into logs. The handler is
     * allowed to say which endpoint failed, nothing more.
     */
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
    upstream.mockRejectedValue(new Error('fetch failed'));

    await call('POST', ['chat'], {
      headers: { 'X-User-Token': 'super-secret-token' },
      body: JSON.stringify({ message: 'my private question' }),
    });

    const text = logged.join('\n');
    expect(text).not.toContain('super-secret-token');
    expect(text).not.toContain('server-only-key');
    expect(text).not.toContain('my private question');
  });
});
