/**
 * SSE plumbing, both directions.
 *
 * Out: one `event:`/`data:` frame per message, flushed to the browser as it is
 * produced — that is the whole point of the stream, so nothing here buffers.
 *
 * In: the same format, read back from an OpenAI-compatible provider, which is what
 * every hosted model speaks. Parsing is deliberately tolerant: a chunk can split a
 * frame in half, and a provider can send a stray comment line or a keep-alive.
 */

import type { StreamEvent } from './types';

const encoder = new TextEncoder();

export function sseFrame(event: StreamEvent): Uint8Array {
  return encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);
}

export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  // Vercel's edge buffers responses unless told not to; this is the header that
  // keeps tokens arriving one at a time instead of all at once at the end.
  'X-Accel-Buffering': 'no',
} as const;

/** Read an upstream SSE body as text chunks of `data:` payloads. */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        for (const line of frame.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(':')) continue;
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload && payload !== '[DONE]') yield payload;
        }

        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** A POST→stream client for the app's own endpoint, used by the chat UI. */
export async function* streamChat(
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    yield {
      event: 'error',
      data: { message: text || `The server answered ${response.status} with no body.` },
    };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        let name = 'message';
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) name = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }

        if (data) {
          try {
            yield { event: name, data: JSON.parse(data) } as StreamEvent;
          } catch {
            // A truncated frame at the end of an aborted stream is not an error
            // worth surfacing; the next one will be complete or the stream ends.
          }
        }

        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}
