/**
 * GET /api/health — what this deployment is, and whether it can answer.
 *
 * The same route a Vercel uptime check would hit, and the same one a person can open
 * to find out why chat is in demo mode without reading the logs.
 */

import { NextResponse } from 'next/server';

import { resolveProvider } from '@/lib/chat/answer';

export const runtime = 'nodejs';

export function GET() {
  const provider = resolveProvider();

  return NextResponse.json({
    status: 'ok',
    service: 'soham-service',
    deployment: 'single Next.js app',
    model: provider ? { configured: true, name: provider.model, baseUrl: provider.baseUrl } : { configured: false, reason: 'MODEL_API_KEY is not set; chat answers from the built-in demo.' },
    time: new Date().toISOString(),
  });
}
