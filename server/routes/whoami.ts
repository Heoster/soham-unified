/**
 * `GET /api/whoami` — one request that answers "is this browser signed in as
 * far as the server is concerned?"
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 *
 * Identity can fail in ways that leave the product *working*, and that is what
 * makes it expensive. In December 2026 every signed-in turn was served
 * anonymously for five days — the server was checking Firebase tokens against
 * Supabase — while chat, streaming and the UI all looked healthy. The only
 * evidence was a warning in a log nobody was reading and a `degradedLayers`
 * field in an exported chat.
 *
 * So identity gets an endpoint the way the model providers get `/api/health`:
 * send the same `X-User-Token` the chat sends, and get back whether it verified,
 * which uid it names, which authority checked it, and — when it failed — the
 * exact reason and what to set.
 *
 * ├─ verified: true    → {uid, provider, project}
 * ├─ verified: false   → {reason, code, config: {ready, mismatch, problem, hint}}
 * └─ no token at all   → {reason: 'NO_TOKEN'}   (anonymous chat, as designed)
 *
 * It returns no data and no secrets: only the caller's own uid, the public
 * project id, and the shape of the server's configuration.
 */

import type { Request, Response } from 'express';
import { describeIdentityConfig, type IdentityErrorCode } from '../middleware/user-identity';

export interface WhoamiBody {
  /** Did the server accept the token on this request? */
  verified: boolean;
  /** The verified uid — the id every read and write is scoped to. */
  uid: string | null;
  /** Which authority checked it. */
  provider: 'firebase' | 'supabase';
  /** Public Firebase project id, when the provider is Firebase. */
  project: string | null;
  /** Why the token was not accepted, when it was presented and refused. */
  reason?: 'unavailable' | 'invalid' | 'NO_TOKEN';
  /** The precise cause: PROJECT_MISMATCH, TOKEN_EXPIRED, BAD_SIGNATURE, … */
  code?: IdentityErrorCode | 'KEY_SET_UNAVAILABLE' | 'NO_TOKEN' | null;
  /** Whether *anything* could verify with this server's configuration. */
  config: {
    ready: boolean;
    mismatch: boolean;
    problem?: string;
    hint?: string;
  };
}

export function whoamiHandler(req: Request, res: Response): void {
  const description = describeIdentityConfig();
  res.setHeader('Cache-Control', 'no-store, private');

  const config = {
    ready: description.ready,
    mismatch: description.mismatch,
    problem: description.problem,
    hint: description.hint,
  };

  if (req.verifiedUserId) {
    const body: WhoamiBody = {
      verified: true,
      uid: req.verifiedUserId,
      provider: description.provider,
      project: description.project ?? null,
      config,
    };
    res.status(200).json(body);
    return;
  }

  /*
   * A presented-but-unverifiable token is still a successful HTTP exchange —
   * the request was answered, anonymously, on purpose. 200 here keeps this
   * endpoint readable from a browser console without a token-refresh dance.
   */
  const presented = Boolean(req.identityDegraded);
  const body: WhoamiBody = {
    verified: false,
    uid: null,
    provider: description.provider,
    project: description.project ?? null,
    reason: presented ? req.identityDegraded : 'NO_TOKEN',
    code: presented ? (req.identityCode as WhoamiBody['code']) ?? null : 'NO_TOKEN',
    config,
  };
  res.status(presented ? 200 : 401).json(body);
}
