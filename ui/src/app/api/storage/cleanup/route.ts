/**
 * Storage Cleanup API
 * Cleans up old uploaded files from local storage
 */

import { NextRequest, NextResponse } from 'next/server';
import { getStorageService } from '@/lib/local-storage-service';
import { requireOperatorToken } from '@/lib/api-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  /*
   * Operational endpoint, server-to-server only.
   *
   * It used to fall back to the literal string 'cleanup-secret-token' when
   * `STORAGE_CLEANUP_TOKEN` was unset — a password printed in the source of a
   * public repository. Unset now means *disabled* (503), and the comparison is
   * constant-time.
   */
  const refusal = requireOperatorToken(request, 'STORAGE_CLEANUP_TOKEN');
  if (refusal) return refusal;

  try {

    // Get max age from query params (default: 24 hours)
    const { searchParams } = new URL(request.url);
    const maxAgeHours = parseInt(searchParams.get('maxAge') || '24', 10);
    const maxAgeMs = maxAgeHours * 60 * 60 * 1000;

    // Clean up old files
    const storageService = getStorageService();
    const deletedCount = await storageService.cleanupOldFiles(maxAgeMs);

    // Get storage stats
    const stats = await storageService.getStats();

    return NextResponse.json({
      success: true,
      deletedCount,
      stats,
      message: `Cleaned up ${deletedCount} files older than ${maxAgeHours} hours`,
    });
  } catch (error) {
    console.error('[Storage Cleanup] Error:', error);
    
    return NextResponse.json(
      {
        error: 'Cleanup failed',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}

// GET endpoint to check storage stats
export async function GET() {
  try {
    const storageService = getStorageService();
    const stats = await storageService.getStats();

    return NextResponse.json({
      success: true,
      stats,
    });
  } catch (error) {
    console.error('[Storage Stats] Error:', error);
    
    return NextResponse.json(
      {
        error: 'Failed to get stats',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
