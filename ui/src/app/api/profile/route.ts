/**
 * `/api/profile` — a user's own profile, and nothing else.
 *
 * ── What was wrong ──────────────────────────────────────────────────────────
 *
 * `GET /api/profile?userId=anything` returned that user's profile to anyone,
 * with `Access-Control-Allow-Origin: *`. The id was the only thing standing
 * between a stranger and someone's stored preferences and memories, and ids are
 * not secrets — they appear in URLs, exports and logs. POST and DELETE were just
 * as open, so a stranger could also rewrite or delete a profile.
 *
 * ── The rule now ────────────────────────────────────────────────────────────
 *
 * The token decides. A `userId` in the query or body is still accepted (the UI
 * sends it) but it must equal the uid the token names — otherwise 403
 * `USER_ID_MISMATCH`. No wildcard CORS: these are the app's own screens, not a
 * public API.
 */

import { NextRequest, NextResponse } from 'next/server';
import { UserProfileService } from '@/lib/user-profile-service';
import { requireUser } from '@/lib/api-auth';

const corsHeaders = {
  'Cache-Control': 'no-store',
};

/**
 * The uid this request may act on, or the refusal to send instead.
 *
 * Anonymous requests are refused outright: a profile is stored data, and there
 * is no such thing as a public one.
 */
async function ownerFor(request: NextRequest, claimed?: string | null) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return { response: user };

  const named = typeof claimed === 'string' && claimed.length > 0 ? claimed : undefined;
  if (named && named !== user.uid) {
    return {
      response: NextResponse.json(
        {
          error: 'USER_ID_MISMATCH',
          code: 'USER_ID_MISMATCH',
          message: 'A profile can only be read or changed by its owner.',
        },
        { status: 403, headers: corsHeaders },
      ),
    };
  }

  return { uid: user.uid };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

/**
 * GET /api/profile?userId=xxx
 * Get user profile
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const owner = await ownerFor(request, searchParams.get('userId'));
    if (owner.response) return owner.response;
    const userId = owner.uid!;

    const profile = await UserProfileService.getProfile(userId);

    if (!profile) {
      return NextResponse.json(
        { error: 'Profile not found' },
        { status: 404, headers: corsHeaders }
      );
    }

    return NextResponse.json({ profile }, { headers: corsHeaders });
  } catch (error) {
    console.error('[Profile API] GET error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * POST /api/profile
 * Create or update user profile
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { communicationStyle, preferences } = body;
    const owner = await ownerFor(request, body?.userId);
    if (owner.response) return owner.response;
    const userId = owner.uid!;

    let profile = await UserProfileService.getProfile(userId);

    if (!profile) {
      profile = {
        userId,
        communicationStyle,
        preferences,
        memories: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    } else {
      if (communicationStyle) profile.communicationStyle = communicationStyle;
      if (preferences) profile.preferences = { ...profile.preferences, ...preferences };
    }

    const updatedProfile = await UserProfileService.upsertProfile(profile);

    return NextResponse.json(
      { success: true, profile: updatedProfile },
      { headers: corsHeaders }
    );
  } catch (error) {
    console.error('[Profile API] POST error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * DELETE /api/profile?userId=xxx&action=clearMemories|deleteProfile
 * Clear memories or delete profile
 */
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const action = searchParams.get('action');
    const owner = await ownerFor(request, searchParams.get('userId'));
    if (owner.response) return owner.response;
    const userId = owner.uid!;

    if (action === 'clearMemories') {
      await UserProfileService.clearMemories(userId);
      return NextResponse.json(
        { success: true, message: 'Memories cleared' },
        { headers: corsHeaders }
      );
    } else if (action === 'deleteProfile') {
      await UserProfileService.deleteProfile(userId);
      return NextResponse.json(
        { success: true, message: 'Profile deleted' },
        { headers: corsHeaders }
      );
    } else {
      return NextResponse.json(
        { error: 'Invalid action. Use clearMemories or deleteProfile' },
        { status: 400, headers: corsHeaders }
      );
    }
  } catch (error) {
    console.error('[Profile API] DELETE error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders }
    );
  }
}
