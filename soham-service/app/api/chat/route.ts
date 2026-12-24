/**
 * POST /api/chat — the whole backend.
 *
 * This is the reason the service is one deployable. The route lives beside the
 * pages it serves, so there is no CORS to configure, no second URL to keep in sync,
 * no shared secret between two hosts, and no cold second service: Vercel runs both
 * halves of the request.
 *
 * The contract is SSE, and it is deliberately chatty about what is happening:
 * `meta` says who will answer (a model, or the built-in demo), `tool` frames report
 * work as it starts and finishes, `token` frames carry the text, `done` closes the
 * accounting. Anything that goes wrong becomes an `error` frame rather than a
 * dropped connection, because a dropped connection is indistinguishable from a slow
 * one in a UI.
 */

import { NextResponse } from 'next/server';

import { demoScript, resolveProvider, tokenize } from '@/lib/chat/answer';
import { readSseData, SSE_HEADERS, sseFrame } from '@/lib/chat/stream';
import type { ChatRequestBody, StreamEvent } from '@/lib/chat/types';

export const runtime = 'nodejs';
export const maxDuration = 30;

const MAX_MESSAGES = 40;
const MAX_CHARS = 8_000;

function badRequest(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

/** Validate the body once, here, so every branch below can trust it. */
function parseBody(raw: unknown): ChatRequestBody | string {
  if (!raw || typeof raw !== 'object') return 'Expected a JSON object: { messages: [...] }.';
  const messages = (raw as ChatRequestBody).messages;
  if (!Array.isArray(messages) || messages.length === 0) return 'Expected messages to be a non-empty array.';
  if (messages.length > MAX_MESSAGES) return `Too many messages (${messages.length}); the limit is ${MAX_MESSAGES}.`;

  let total = 0;
  for (const message of messages) {
    if (!message || typeof message.content !== 'string' || typeof message.role !== 'string') {
      return 'Every message needs a string role and a string content.';
    }
    total += message.content.length;
  }
  if (total > MAX_CHARS) return `That conversation is ${total} characters; the limit is ${MAX_CHARS}.`;

  return { messages: messages.map(({ role, content }) => ({ role, content })), ink: (raw as ChatRequestBody).ink };
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('Body must be JSON.');
  }

  const parsed = parseBody(body);
  if (typeof parsed === 'string') return badRequest(parsed);

  const lastUser = [...parsed.messages].reverse().find(message => message.role === 'user');
  if (!lastUser) return badRequest('There is no user message to answer.');

  const provider = resolveProvider();
  const startedAt = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: StreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(sseFrame(event));
        } catch {
          closed = true;
        }
      };

      const finish = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed by the client going away — nothing to do.
        }
      };

      request.signal.addEventListener('abort', finish);

      try {
        if (provider) {
          send({ event: 'meta', data: { mode: 'live', model: provider.model } });
          const tokens = await streamFromProvider(provider, parsed.messages, send, request.signal);
          send({ event: 'done', data: { ms: Date.now() - startedAt, tokens } });
        } else {
          send({ event: 'meta', data: { mode: 'demo', model: 'built-in demo' } });
          const tokens = await streamDemo(lastUser.content, send, request.signal);
          send({ event: 'done', data: { ms: Date.now() - startedAt, tokens } });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        send({ event: 'error', data: { message } });
      } finally {
        finish();
      }
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

/* ─── The demo path ──────────────────────────────────────────────────────── */

async function streamDemo(
  prompt: string,
  send: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<number> {
  const script = demoScript(prompt);

  // A tool call that starts and finishes, so the card in the UI has something real
  // to show: the timing below is the timing of the work, not an animation delay.
  const startedAt = Date.now();
  send({ event: 'tool', data: { ...script.tool, status: 'running', summary: 'Working…' } });
  await sleep(Math.min(140, 20 + prompt.length), signal);
  send({ event: 'tool', data: { ...script.tool, status: 'done', ms: Date.now() - startedAt } });

  const tokens = tokenize(script.paragraphs);
  let sent = 0;

  for (const token of tokens) {
    if (signal.aborted) break;
    send({ event: 'token', data: { text: token } });
    sent++;
    // Punctuation and paragraph breaks get a beat; words do not. This is what makes
    // a scripted answer read like something being written rather than emitted.
    const pause = token === '\n\n' ? 90 : /[.!?:;]$/.test(token) ? 55 : 16;
    await sleep(pause, signal);
  }

  return sent;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/* ─── The live path ──────────────────────────────────────────────────────── */

async function streamFromProvider(
  provider: { baseUrl: string; apiKey: string; model: string },
  messages: Array<{ role: string; content: string }>,
  send: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<number> {
  const response = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({ model: provider.model, messages, stream: true }),
    signal,
  });

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    throw new Error(
      `The model provider answered ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}. Check MODEL_API_KEY / MODEL_NAME.`,
    );
  }

  let tokens = 0;
  for await (const payload of readSseData(response.body)) {
    if (signal.aborted) break;
    let parsed: { choices?: Array<{ delta?: { content?: string } }>; error?: { message?: string } };
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }

    if (parsed.error?.message) throw new Error(parsed.error.message);

    const text = parsed.choices?.[0]?.delta?.content;
    if (text) {
      tokens++;
      send({ event: 'token', data: { text } });
    }
  }

  return tokens;
}
