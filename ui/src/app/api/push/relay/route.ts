import {NextResponse} from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rate-limiter';

/**
 * POST /api/push/relay
 * ─────────────────────────────────────────────────────────────────────────────
 * Bridges the notification worker back to the open tab.
 *
 * Why this is needed: a background push is handled entirely by
 * /firebase-messaging-sw.js, out of reach of the page. The messaging SDK only
 * hands a payload to the page (onMessage) when a tab is *visible*, because in
 * that case it skips showing an OS notification. So a message that arrives
 * while the tab is visible but unfocused — or seconds before the user switches
 * back — would otherwise be shown by the OS and never appear inside SOHAM.
 *
 * The worker posts the payload here on a broadcast channel; this route fans it
 * out to every tab listening on an EventSource stream, and the app renders it as
 * an in-app notice. Nothing is confirmed or acknowledged: this is a display
 * hint, and a tab that happens to be closed just misses it.
 *
 * Honest limitation: a serverless deployment (Vercel) gives each request its own
 * instance, so a POST and a GET from the same browser can land on different
 * instances and the relay finds no subscriber. The in-app notice then simply
 * does not appear — the OS notification still does, which is the behaviour
 * before this file existed. Running under a single Node process (self-hosted,
 * `next start`) it works as intended. EventSource reconnects automatically, so
 * the stream repairs itself when a tab lands on a fresh instance.
 * ─────────────────────────────────────────────────────────────────────────────
 */

// Always dynamic: an event stream must not be prerendered or cached.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface Subscriber {
  controller: ReadableStreamDefaultController<Uint8Array>;
  heartbeat: ReturnType<typeof setInterval>;
}

/**
 * Module scope, not request scope. A Next.js route module is instantiated once
 * per server process, so this map survives between requests in the same
 * instance — which is exactly the lifetime of a live stream.
 */
const subscribers = new Set<Subscriber>();

const encoder = new TextEncoder();

/** Idle streams are closed by proxies; a comment frame every 25 s keeps them. */
const HEARTBEAT_MS = 25_000;

/** Refuse to hold a connection forever on a server that forgot to close it. */
const MAX_STREAM_MS = 10 * 60 * 1000;

export function GET(request: Request) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // Controller already closed — the abort handler below will clean up.
        }
      };

      // Sent immediately so the client knows the stream is real and can treat a
      // silent stream as "still connected" rather than "failed and retrying".
      send(': connected\n\n');

      const heartbeat = setInterval(() => send(': keep-alive\n\n'), HEARTBEAT_MS);
      const expiry = setTimeout(() => {
        send('event: bye\ndata: reconnect\n\n');
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }, MAX_STREAM_MS);

      const subscriber: Subscriber = {controller, heartbeat};

      function cleanup() {
        clearInterval(heartbeat);
        clearTimeout(expiry);
        subscribers.delete(subscriber);
      }

      subscribers.add(subscriber);

      request.signal.addEventListener('abort', () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      Connection: 'keep-alive',
      // Nginx buffers text/event-stream by default and the stream arrives in
      // one lump when the client disconnects.
      'X-Accel-Buffering': 'no',
    },
  });
}

/*
 * Rate limited per address: the endpoint is intentionally unauthenticated (see
 * the note below), which makes it the one place a stranger can put words in a
 * browser's notification stream. A limit does not stop a determined sender, but
 * it stops a loop.
 */
const PUSH_LIMIT = { limit: 10, windowMs: 60_000, prefix: 'push-relay' } as const;

export async function POST(request: Request) {
  const gate = checkRateLimit(getClientIp(request), PUSH_LIMIT);
  if (!gate.success) {
    return NextResponse.json(
      {error: 'RATE_LIMITED'},
      {status: 429, headers: {'Retry-After': String(Math.ceil(gate.retryAfterMs / 1000))}},
    );
  }

  // Parse before the "nobody listening" shortcut. A malformed request is a
  // client bug whether or not a tab happens to be connected, and answering it
  // with 200 would hide that.
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({error: 'Expected a JSON body.'}, {status: 400});
  }

  if (subscribers.size === 0) {
    return NextResponse.json({delivered: 0});
  }

  const title = typeof (payload as {title?: unknown})?.title === 'string'
    ? ((payload as {title: string}).title).slice(0, 200)
    : '';
  const body = typeof (payload as {body?: unknown})?.body === 'string'
    ? ((payload as {body: string}).body).slice(0, 2000)
    : '';
  /*
   * `link` must stay on this site.
   *
   * Without that check, an unauthenticated POST could put "Your session expired
   * — sign in here" in the notification stream with a link to anywhere, which is
   * a phishing page delivered by the app itself. Relative paths only.
   */
  const rawLink = typeof (payload as {link?: unknown})?.link === 'string'
    ? (payload as {link: string}).link.trim()
    : '';
  const link = rawLink.startsWith('/') && !rawLink.startsWith('//') ? rawLink.slice(0, 500) : '';

  // Deliberately no authentication: the payload is display text the same
  // browser already received from FCM, it is never stored, and it is delivered
  // only to streams this instance is holding. Requiring a secret would mean
  // embedding one in a public service worker, which is worse.
  const frame = `event: push\ndata: ${JSON.stringify({title, body, link})}\n\n`;

  let delivered = 0;
  for (const subscriber of subscribers) {
    try {
      subscriber.controller.enqueue(encoder.encode(frame));
      delivered += 1;
    } catch {
      subscribers.delete(subscriber);
      clearInterval(subscriber.heartbeat);
    }
  }

  return NextResponse.json({delivered});
}
