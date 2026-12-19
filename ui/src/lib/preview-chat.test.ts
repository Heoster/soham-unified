/**
 * The preview's transport.
 *
 * The preview is a second *renderer* of the chat, not a second chat client, so
 * what it must get right is narrow and easy to break silently: the endpoint it
 * posts to, the anonymous (not refused) identity, and the SSE frames it turns
 * into text. A mis-parsed frame shows an empty answer rather than an error,
 * which is exactly the class of bug these tests exist to prevent.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sohamFetch = vi.fn();

vi.mock('./soham-fetch', () => ({
  sohamFetch: (...args: unknown[]) => sohamFetch(...args),
  userMessageFor: (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.'),
}));

/** A response whose body emits exactly these bytes, in one chunk each. */
function sseResponse(chunks: string[], init: ResponseInit = { status: 200 }): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, init);
}

/** Shape the backend actually sends, including a frame this client ignores. */
function frame(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

describe('streamPreview', () => {
  beforeEach(() => {
    sohamFetch.mockReset();
  });

  it('posts to /chat/stream as an anonymous caller', async () => {
    const { streamPreview } = await import('./preview-chat');
    sohamFetch.mockResolvedValue(sseResponse([frame({ type: 'token', text: 'hi' })]));

    await streamPreview({ message: 'hello', onToken: () => {} });

    const [path, init, options] = sohamFetch.mock.calls[0] as [string, RequestInit, { requireUser?: boolean }];
    expect(path).toBe('/chat/stream');
    // Anonymous must be a choice, not an accident that turns into a 401.
    expect(options).toEqual({ requireUser: false });
    expect(JSON.parse(String(init.body))).toMatchObject({
      message: 'hello',
      settings: { model: 'auto' },
    });
  });

  it('turns token frames into text in order, across chunk boundaries', async () => {
    const { streamPreview } = await import('./preview-chat');
    // The boundary falls mid-frame: a naive parser loses this word.
    sohamFetch.mockResolvedValue(
      sseResponse(['data: {"type":"token","text":"In', 'k"}', '\n\n' + frame({ type: 'token', text: ' well' })]),
    );

    let text = '';
    const result = await streamPreview({ message: 'hi', onToken: (token) => (text += token) });

    expect(result.ok).toBe(true);
    expect(text).toBe('Ink well');
  });

  it('reports status frames without treating them as text', async () => {
    const { streamPreview } = await import('./preview-chat');
    sohamFetch.mockResolvedValue(
      sseResponse([frame({ type: 'status', text: 'Searching…' }), frame({ type: 'token', text: 'ok' })]),
    );

    const statuses: string[] = [];
    let text = '';
    await streamPreview({
      message: 'hi',
      onToken: (token) => (text += token),
      onStatus: (status) => statuses.push(status),
    });

    expect(statuses).toEqual(['Searching…']);
    expect(text).toBe('ok');
  });

  it('keeps the model name from the meta frame', async () => {
    const { streamPreview } = await import('./preview-chat');
    sohamFetch.mockResolvedValue(sseResponse([frame({ type: 'meta', modelUsed: 'groq-gpt-oss-20b' })]));

    const result = await streamPreview({ message: 'hi', onToken: () => {} });
    expect(result.modelUsed).toBe('groq-gpt-oss-20b');
  });

  it('surfaces an error frame instead of an empty answer', async () => {
    const { streamPreview } = await import('./preview-chat');
    sohamFetch.mockResolvedValue(
      sseResponse([frame({ type: 'error', message: 'Provider refused the request.' })]),
    );

    const result = await streamPreview({ message: 'hi', onToken: () => {} });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Provider refused the request.');
  });

  it('turns a non-2xx response into a readable failure', async () => {
    const { streamPreview } = await import('./preview-chat');
    sohamFetch.mockResolvedValue(new Response('upstream down', { status: 503 }));

    const result = await streamPreview({ message: 'hi', onToken: () => {} });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('503');
  });

  it('treats a caller abort as a stop, not an error', async () => {
    const { streamPreview } = await import('./preview-chat');
    const controller = new AbortController();
    sohamFetch.mockImplementation(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });

    const result = await streamPreview({ message: 'hi', signal: controller.signal, onToken: () => {} });
    expect(result).toMatchObject({ ok: true, aborted: true });
  });
});
