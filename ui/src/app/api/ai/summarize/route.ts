import { NextRequest, NextResponse } from 'next/server';
import { enhancedSummarize } from '@/ai/flows/enhanced-summarize';
import { requireUser } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  /*
   * Sign-in required, checked at the edge.
   *
   * This route calls a model with the deployment's own key. Before this gate it
   * answered anyone — no token, no rate limit, 20 MB of accepted body — which
   * made it the cheapest way to spend someone else's provider budget.
   */
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;

  try {
    const body = await request.json();
    const { text, style, preferredModel } = body;

    if (!text || typeof text !== 'string') {
      return NextResponse.json(
        { error: 'Text is required and must be a string' },
        { status: 400 }
      );
    }

    const result = await enhancedSummarize({
      text,
      style,
      preferredModel,
    });

    return NextResponse.json(result);
  } catch (error) {
    console.error('Summarize API error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      { error: errorMessage },
      { status: 500 }
    );
  }
}
