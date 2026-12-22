/**
 * /api/ai/play-video — the "not this one, try again" request.
 *
 * The stream already delivers a video the moment it is found, so this route is
 * only for two things the stream cannot do:
 *   • re-running a search the user retried from a failure card
 *   • searching from a message that is reloaded from history
 *
 * It proxies to the Express backend's POST /api/ai/play-video. The response is
 * normalised here into the same shape the `play` SSE event uses, so the card
 * does not care which path produced the video:
 *
 *   {ok: true,  query, video, candidates: [...]}
 *   {ok: false, query, message}
 *
 * ── Backend contract (Render) ────────────────────────────────────────────────
 * POST /api/ai/play-video
 *   body: {query: string, limit?: number}       limit defaults to 5
 *   200:  {ok: true,
 *          query,
 *          video:      {videoId, title, channel, thumbnailUrl, duration},
 *          candidates: [ ...up to 5, the picked one first ]}
 *   200:  {ok: false, query, message}           nothing found / not embeddable
 *   4xx/5xx: {ok: false, message}               the UI shows the failure card
 */

import {NextRequest, NextResponse} from 'next/server';
import {demoVideoSearch} from '@/app/api/chat-demo/demo-videos';

/*
 * Forward the user's identity to the backend.
 *
 * This route is a thin proxy, and until now it dropped `X-User-Token` — so a
 * signed-in visitor arrived at the backend looking anonymous, which costs them
 * their memory, their per-account allowance and (on private routes) the request
 * itself. The header is only ever forwarded, never interpreted here: the backend
 * verifies the signature.
 */
function withUserToken(request: Request | undefined, headers: Record<string, string>): Record<string, string> {
  // `undefined` for an OPTIONS preflight, which carries no identity to forward.
  const token = request?.headers.get('x-user-token');
  if (token) headers['X-User-Token'] = token;
  return headers;
}


const SERVER_URL =
  process.env.NEXT_PUBLIC_SERVER_URL ||
  process.env.SERVER_URL ||
  'http://localhost:8080';

const SOHAM_API_KEY = process.env.SOHAM_API_KEY;
const TIMEOUT_MS = 30_000;

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, {status: 204, headers: CORS});
}

export async function POST(request: NextRequest) {
  let body: {query?: unknown; limit?: unknown};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {ok: false, message: 'Request body must be valid JSON.'},
      {status: 400, headers: CORS},
    );
  }

  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 200) : '';
  if (!query) {
    return NextResponse.json(
      {ok: false, message: 'A search query is required.'},
      {status: 400, headers: CORS},
    );
  }

  // Local development without the Express backend: the same demo search the
  // demo chat stream uses, so the retry button is testable end to end.
  if (process.env.NODE_ENV !== 'production' && process.env.CHAT_DEMO === 'true') {
    return NextResponse.json(demoVideoSearch(query), {status: 200, headers: CORS});
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const upstream = await fetch(`${SERVER_URL}/api/ai/play-video`, {
      method: 'POST',
      headers: withUserToken(request, {
        'Content-Type': 'application/json',
        ...(SOHAM_API_KEY ? {Authorization: `Bearer ${SOHAM_API_KEY}`} : {}),
      }),
      body: JSON.stringify({
        query,
        limit: typeof body.limit === 'number' ? Math.min(Math.max(1, body.limit), 10) : 5,
      }),
      signal: controller.signal,
      cache: 'no-store',
    });

    const data = await upstream.json().catch(() => ({}));
    const payload = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;

    // The backend may nest the result under `data`; flatten it for the UI.
    const result = (payload.data && typeof payload.data === 'object'
      ? (payload.data as Record<string, unknown>)
      : payload) as Record<string, unknown>;

    const candidates = Array.isArray(result.candidates) ? result.candidates : [];
    const ok = typeof result.ok === 'boolean' ? result.ok : upstream.ok && candidates.length > 0;

    return NextResponse.json(
      {
        ok,
        query: typeof result.query === 'string' ? result.query : query,
        video: result.video ?? candidates[0] ?? null,
        candidates,
        message:
          typeof result.message === 'string'
            ? result.message
            : upstream.ok
              ? undefined
              : `Video search failed (${upstream.status}).`,
      },
      {status: 200, headers: CORS},
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown error';
    const timedOut = controller.signal.aborted;
    // The card shows this text, so it has to read like a sentence.
    const message = timedOut
      ? 'The video search timed out. Please retry.'
      : "The video search could not reach SOHAM's server. Please retry.";
    console.error('[play-video] backend error:', detail);
    return NextResponse.json({ok: false, query, message}, {status: 200, headers: CORS});
  } finally {
    clearTimeout(timer);
  }
}
