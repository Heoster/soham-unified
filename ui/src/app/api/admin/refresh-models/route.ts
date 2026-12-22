import { NextResponse } from 'next/server';
import { resetModelRegistry } from '@/lib/model-registry';
import { requireOperatorToken } from '@/lib/api-auth';

/**
 * Model Registry Refresh Endpoint
 * Allows refreshing the model registry cache without restarting the app
 * Useful after updating API keys or model configurations
 */

export async function POST(request: Request) {
  /*
   * An operator control, not a public one.
   *
   * It was a bare POST that reset the model registry for everyone — an
   * unauthenticated cache flush, and a free way to make every subsequent request
   * cold. `ADMIN_TOKEN` guards it; unset means disabled.
   */
  const refusal = requireOperatorToken(request, 'ADMIN_TOKEN');
  if (refusal) return refusal;

  try {
    // Reset the model registry to reload configurations
    resetModelRegistry();
    
    return NextResponse.json({ 
      success: true, 
      message: 'Model registry refreshed successfully. All model configurations have been reloaded.',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    
    return NextResponse.json(
      { 
        success: false, 
        error: errorMessage,
        message: 'Failed to refresh model registry',
      }, 
      { status: 500 }
    );
  }
}

// Also support GET for easy testing
export async function GET() {
  return NextResponse.json({
    message: 'Model registry refresh endpoint. Use POST to refresh.',
    usage: 'POST /api/admin/refresh-models',
  });
}
