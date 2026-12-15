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

    const response = await call('GET', ['documents']);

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
    const response = await call('GET', ['documents']);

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

    const sent = (upstream.mock.calls[0][1] as RequestInit).body as ArrayBuffer;
    expect(new TextDecoder().decode(sent)).toContain('%PDF-1.4');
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
    });
    await GET(request, { params: { path: ['documents'] } });

    expect(String(upstream.mock.calls[0][0])).toContain('userId=abc');
  });

  it('sends no body on a GET', async () => {
    await call('GET', ['documents']);

    expect((upstream.mock.calls[0][1] as RequestInit).body).toBeUndefined();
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
