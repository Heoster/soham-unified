import { NextRequest, NextResponse } from 'next/server';
import { proxyToServer } from '@/lib/proxy';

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


export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!body.query || typeof body.query !== 'string' || !body.query.trim()) {
    return NextResponse.json({ error: 'query is required' }, { status: 400 });
  }

  return proxyToServer('/api/ai/search', body);
}
