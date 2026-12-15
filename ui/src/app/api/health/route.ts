/**
 * GET /api/health
 * Returns health status of both the Next.js app and the Express backend.
 */

import { NextResponse } from 'next/server';

const SERVER_URL = process.env.NEXT_PUBLIC_SERVER_URL || process.env.SERVER_URL || 'http://localhost:8080';
const SOHAM_API_KEY = process.env.SOHAM_API_KEY;

export async function GET() {
  let backendStatus: 'ok' | 'unreachable' = 'unreachable';
  let backendData: Record<string, unknown> = {};

  try {
    const res = await fetch(`${SERVER_URL}/api/health`, {
      headers: { 'Authorization': `Bearer ${SOHAM_API_KEY}` },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      backendStatus = 'ok';
      backendData = await res.json().catch(() => ({}));
    }
  } catch {
    backendStatus = 'unreachable';
  }

  const body = {
    status: backendStatus === 'ok' ? 'ok' : 'degraded',
    frontend: 'ok',
    backend: backendStatus,
    timestamp: new Date().toISOString(),
    env: process.env.NODE_ENV,
    // The internal Render URL and the backend's own diagnostics are for
    // development only: in public they are a map of the deployment.
    ...(process.env.NODE_ENV === 'production'
      ? {}
      : {backendUrl: SERVER_URL, backendDetails: backendData}),
  };

  return NextResponse.json(body, {
    status: backendStatus === 'ok' ? 200 : 503,
    headers: {'Cache-Control': 'no-store'},
  });
}
