import { NextRequest, NextResponse } from 'next/server';
import { enhancedImageSolver } from '@/ai/flows/enhanced-image-solver';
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
    const { imageDataUri, problemType, preferredModel } = body;

    if (!imageDataUri || typeof imageDataUri !== 'string') {
      return NextResponse.json(
        { error: 'Image data URI is required and must be a string' },
        { status: 400 }
      );
    }

    const result = await enhancedImageSolver({
      imageDataUri,
      problemType,
      preferredModel,
    });

    return NextResponse.json(result);
  } catch (error) {
    console.error('Image solver API error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      { error: errorMessage },
      { status: 500 }
    );
  }
}
