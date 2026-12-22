/**
 * Text-to-Speech API — proxies to backend /api/voice/tts
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, getClientIp, LIMITS } from '@/lib/rate-limiter';
import { requireUser } from '@/lib/api-auth';

const SERVER_URL = process.env.NEXT_PUBLIC_SERVER_URL || process.env.SERVER_URL || 'http://localhost:8080';
const SOHAM_API_KEY = process.env.SOHAM_API_KEY;

/**
 * Forward the user's identity as well as the service key.
 *
 * The service key authenticates the application; `X-User-Token` tells the
 * backend *whose* allowance this is. Without it, every signed-in caller was
 * metered as an anonymous IP — and after the access policy, refused outright.
 */
function backendHeaders(userToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${SOHAM_API_KEY}`,
  };
  if (userToken) headers['X-User-Token'] = userToken;
  return headers;
}

export async function POST(request: NextRequest) {
  /*
   * Sign-in required: this route spends the deployment's provider budget on
   * behalf of the caller, so an anonymous request is refused here rather than
   * after a model has been called.
   */
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;

  const ip = getClientIp(request);
  const rl = checkRateLimit(ip, LIMITS.tts);
  if (!rl.success) {
    return NextResponse.json(
      { success: false, error: 'RATE_LIMITED', message: 'Too many TTS requests.' },
      { status: 429 }
    );
  }
  try {
    const body = await request.json();
    const { text, voice, speed } = body;

    if (!text) {
      return NextResponse.json(
        { success: false, error: 'Text is required' },
        { status: 400 }
      );
    }

    const upstream = await fetch(`${SERVER_URL}/api/voice/tts`, {
      method: 'POST',
      headers: backendHeaders(user.token),
      body: JSON.stringify({ text, voice, speed }),
    });

    const data = await upstream.json().catch(() => ({}));
    return NextResponse.json(data, { status: upstream.status });
  } catch (error) {
    console.error('TTS proxy error:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'TTS failed' },
      { status: 502 }
    );
  }
}

export async function GET(request: NextRequest) {
  /*
   * The GET form is the same paid call with a simpler body, so it needs the same
   * gate. Leaving it open would have made the POST check decorative.
   */
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;

  const searchParams = request.nextUrl.searchParams;
  const text = searchParams.get('text');
  const voice = searchParams.get('voice');

  if (!text) {
    return NextResponse.json(
      { success: false, error: 'Text parameter is required' },
      { status: 400 }
    );
  }

  try {
    const upstream = await fetch(`${SERVER_URL}/api/voice/tts`, {
      method: 'POST',
      headers: backendHeaders(user.token),
      body: JSON.stringify({ text, voice: voice || 'troy' }),
    });

    if (!upstream.ok) {
      const err = await upstream.json().catch(() => ({}));
      return NextResponse.json(err, { status: upstream.status });
    }

    const data = await upstream.json();

    // If backend returns base64 audio, decode and stream it
    if (data.audioBase64) {
      const audioBuffer = Buffer.from(data.audioBase64, 'base64');
      return new NextResponse(audioBuffer, {
        headers: {
          'Content-Type': 'audio/wav',
          'Content-Disposition': 'inline; filename="speech.wav"',
        },
      });
    }

    return NextResponse.json(data, { status: upstream.status });
  } catch (error) {
    console.error('TTS proxy error:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'TTS failed' },
      { status: 502 }
    );
  }
}
