import type { Request, Response, NextFunction } from 'express';
import { createPublicKey, verify } from 'crypto';
import { logger } from '../utils/logger';
// The `requestId` augmentation lives in `./request-id`; importing it keeps this
// module typechecking when it is loaded on its own (its test suite does exactly
// that, and used to fail to compile for want of this line).
import './request-id';

declare global {
  namespace Express {
    interface Request {
      verifiedUserId?: string;
      /**
       * Set when a token was presented but could not be checked, and the
       * request was allowed through *without* identity. See
       * `userIdentityMiddleware` — this is never set together with
       * `verifiedUserId`, and it only ever appears on stateless routes.
       */
      identityDegraded?: 'unavailable' | 'invalid';
      /**
       * The precise reason (`PROJECT_MISMATCH`, `TOKEN_EXPIRED`, …).
       *
       * `identityDegraded` says whether to keep serving the request; this says
       * what to fix. It travels to the client and into the transcript.
       */
      identityCode?: string;
    }
  }
}

/**
 * Identity could not be checked *because the checker was unavailable* — a
 * network failure, a timeout, or a malformed key set from the provider.
 *
 * This is deliberately not the same thing as "the token is invalid": the
 * request is still denied (nothing is verified, so nothing private is read),
 * but the caller is told to retry instead of being told to sign in again. See
 * `userIdentityMiddleware` for why that distinction matters in production.
 */
export class IdentityUnavailableError extends Error {
  /** Present when the outage was really a configuration problem. */
  code?: IdentityErrorCode;
  constructor(message: string, code?: IdentityErrorCode) {
    super(message);
    this.name = 'IdentityUnavailableError';
    this.code = code;
  }
}

/**
 * The code behind any identity failure, for logs, responses and `/api/whoami`.
 *
 * `KEY_SET_UNAVAILABLE` is the default for an outage: Google's keys could not be
 * read, which says nothing about the token.
 */
export function identityErrorCode(error: unknown): IdentityErrorCode | 'KEY_SET_UNAVAILABLE' {
  if (error instanceof IdentityTokenError) return error.code;
  if (error instanceof IdentityUnavailableError) return error.code ?? 'KEY_SET_UNAVAILABLE';
  return 'MALFORMED_TOKEN';
}

/** How long fetched signing keys are reused without asking the provider again. */
const JWK_TTL_MS = 5 * 60 * 1000;
/**
 * How long cached signing keys may still be used when the provider cannot be
 * reached at all. They are public keys for a project we already verified
 * against, so they can only ever *reject* signatures they do not match; the
 * window exists so a rotated-out key cannot be honoured forever.
 */
const JWK_STALE_FALLBACK_MS = 24 * 60 * 60 * 1000;
/** A cold container's first TLS handshake to Google is the usual suspect. */
const JWK_TIMEOUT_MS = 4_000;
/** One retry: a single transient failure must not look like a bad token. */
const JWK_ATTEMPTS = 2;

const FIREBASE_JWK_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let firebaseKeys: { project: string; keys: any[]; fetchedAt: number; expires: number } | undefined;

/** Test hook: forget cached signing keys so each case starts from cold. */
export function __resetIdentityCacheForTests(): void {
  firebaseKeys = undefined;
}

/**
 * Test hook: move the cached keys `ms` back in time, so a case can reach the
 * "past the refresh window but still usable" state without sleeping.
 */
export function __ageIdentityKeysForTests(ms: number): void {
  if (!firebaseKeys) return;
  firebaseKeys.fetchedAt -= ms;
  firebaseKeys.expires -= ms;
}

async function fetchFirebaseKeysOnce(): Promise<any[]> {
  let res: globalThis.Response;
  try {
    res = await fetch(FIREBASE_JWK_URL, { signal: AbortSignal.timeout(JWK_TIMEOUT_MS) });
  } catch (error) {
    // Timeout, DNS failure, TLS failure, offline container.
    throw new IdentityUnavailableError(
      `Identity key fetch failed: ${error instanceof Error ? error.message : 'network error'}`,
    );
  }
  if (!res.ok) throw new IdentityUnavailableError(`Identity key endpoint returned ${res.status}`);
  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new IdentityUnavailableError('Identity key endpoint returned a non-JSON body');
  }
  if (!Array.isArray(data?.keys)) throw new IdentityUnavailableError('Identity key endpoint returned malformed keys');
  return data.keys;
}

/**
 * Fetch the project's signing keys, retrying once, and fall back to keys
 * already cached for the same project when the provider is unreachable.
 *
 * Only infrastructure failures become `IdentityUnavailableError`; a key set
 * that simply does not contain the token's `kid` is a token problem and is
 * handled by the caller.
 */
async function loadFirebaseKeys(project: string): Promise<any[]> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= JWK_ATTEMPTS; attempt++) {
    try {
      return await fetchFirebaseKeysOnce();
    } catch (error) {
      lastError = error;
    }
  }
  if (
    firebaseKeys &&
    firebaseKeys.project === project &&
    Date.now() - firebaseKeys.fetchedAt <= JWK_STALE_FALLBACK_MS
  ) {
    logger.warn('Identity key endpoint unavailable; verifying against cached keys', {
      project,
      ageMs: Date.now() - firebaseKeys.fetchedAt,
      reason: lastError instanceof Error ? lastError.message : 'unknown error',
    });
    firebaseKeys.expires = Date.now() + JWK_TTL_MS;
    return firebaseKeys.keys;
  }
  throw lastError instanceof IdentityUnavailableError
    ? lastError
    : new IdentityUnavailableError('Identity key fetch failed');
}

/**
 * Why a token was refused.
 *
 * A single `Invalid identity` sentence is what made the December 2026 outage
 * invisible: 100 % of signed-in turns were degraded for five days and nothing
 * anywhere said that the server was checking Firebase tokens against Supabase.
 * The code is returned to the client (`error.code`), logged with the warning,
 * and shown by `GET /api/whoami`, so the answer to "why is my chat anonymous?"
 * is one request away.
 */
export type IdentityErrorCode =
  /** The signature does not match any published key. */
  | 'BAD_SIGNATURE'
  /** `kid` is not in the key set — usually a token from another project. */
  | 'UNKNOWN_KEY'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_NOT_YET_VALID'
  /** `aud` names a different Firebase project than this server verifies. */
  | 'PROJECT_MISMATCH'
  | 'ISSUER_MISMATCH'
  /** Not a well-formed JWT, or its header is not RS256. */
  | 'MALFORMED_TOKEN'
  /** Provider says the token is not a user session (a service role, a robot). */
  | 'NOT_A_USER_TOKEN'
  /** The server's own identity configuration cannot verify anything. */
  | 'PROVIDER_MISCONFIGURED'
  /**
   * The token was minted by the *other* provider: this server verifies Supabase
   * while the browser signs in with Firebase (or the reverse). Distinct from
   * `PROJECT_MISMATCH`, which means the right provider and the wrong project —
   * and from `KEY_SET_UNAVAILABLE`, which blames the network for it.
   */
  | 'PROVIDER_MISMATCH';

export class IdentityTokenError extends Error {
  readonly code: IdentityErrorCode;
  constructor(code: IdentityErrorCode, message: string) {
    super(message);
    this.name = 'IdentityTokenError';
    this.code = code;
  }
}

/** Which authority this server verifies against. */
export type IdentityProvider = 'firebase' | 'supabase';

/**
 * One description of the identity configuration, shared by the verifier, the
 * health report, `/api/whoami` and the boot log.
 *
 * `mismatch` is the important field. The browser always signs in with Firebase,
 * so a server that verifies with Supabase refuses every token it is ever given —
 * permanently, silently, 100 % of the time. That is not a bad session and it is
 * not an outage; it is two halves of one product pointing at different
 * authorities, and it needs to say so out loud.
 */
export interface IdentityConfigDescription {
  provider: IdentityProvider;
  /** Public project id the server verifies against. Never a secret. */
  project?: string;
  /** Could a browser's token be verified with this configuration at all? */
  ready: boolean;
  /** True when the environment is self-contradictory (see above). */
  mismatch: boolean;
  /** A sentence naming the exact problem, when there is one. */
  problem?: string;
  /** What the operator should set. */
  hint?: string;
}

export function resolveIdentityProvider(): IdentityProvider {
  const explicit = (process.env.USER_AUTH_PROVIDER || '').trim().toLowerCase();
  if (explicit === 'firebase' || explicit === 'supabase') return explicit;
  return process.env.FIREBASE_PROJECT_ID ? 'firebase' : 'supabase';
}

export function describeIdentityConfig(): IdentityConfigDescription {
  const provider = resolveIdentityProvider();
  const project = (process.env.FIREBASE_PROJECT_ID || '').trim() || undefined;
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
  const supabaseKey = (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const explicit = (process.env.USER_AUTH_PROVIDER || '').trim().toLowerCase();

  if (explicit && explicit !== 'firebase' && explicit !== 'supabase') {
    return {
      provider,
      project,
      ready: false,
      mismatch: false,
      problem: `USER_AUTH_PROVIDER="${explicit}" is not a supported provider (firebase | supabase).`,
      hint: 'Set USER_AUTH_PROVIDER=firebase and FIREBASE_PROJECT_ID=<the project the UI signs in to>.',
    };
  }

  if (provider === 'firebase') {
    if (!project) {
      return {
        provider,
        ready: false,
        mismatch: false,
        problem: 'Firebase verification is selected but FIREBASE_PROJECT_ID is not set.',
        hint: 'Set FIREBASE_PROJECT_ID to the same project as NEXT_PUBLIC_FIREBASE_PROJECT_ID in the UI.',
      };
    }
    return { provider, project, ready: true, mismatch: false };
  }

  // provider === 'supabase'
  const ready = Boolean(supabaseUrl && supabaseKey);
  /*
   * The case that cost five days of memory: Firebase keys are present (so the
   * browser has accounts) but the verifier is Supabase.
   */
  if (project) {
    return {
      provider,
      project,
      ready,
      mismatch: true,
      problem:
        'This server verifies tokens with Supabase, but it is configured for the Firebase project "' +
        project +
        '". Every Firebase ID token sent by the browser will be rejected.',
      hint:
        'Set USER_AUTH_PROVIDER=firebase (FIREBASE_PROJECT_ID is already set), or unset FIREBASE_PROJECT_ID if Supabase really is the authority.',
    };
  }
  if (!ready) {
    return {
      provider,
      ready: false,
      mismatch: false,
      problem: 'No identity provider is configured: FIREBASE_PROJECT_ID is unset and Supabase has no URL/key.',
      hint: 'Set FIREBASE_PROJECT_ID=<project> and USER_AUTH_PROVIDER=firebase.',
    };
  }
  return { provider, ready, mismatch: false };
}

let identityConfigLogged = false;

/**
 * Say once, at boot, what this server will verify and whether that is coherent.
 *
 * Chat survives a misconfiguration (it degrades to anonymous), which is exactly
 * why the misconfiguration has to be loud: nothing else in the product fails
 * when this is wrong.
 */
export function logIdentityConfig(): void {
  if (identityConfigLogged) return;
  identityConfigLogged = true;
  const description = describeIdentityConfig();
  if (description.mismatch || !description.ready) {
    logger.error('Identity is misconfigured — signed-in users will be served anonymously', {
      ...description,
    });
    return;
  }
  /*
   * `provider` alone is not enough: a server pointed at Supabase while the UI
   * signs in with Firebase logs "ready" here and fails every request with
   * `KEY_SET_UNAVAILABLE`, because the authority is reachable-but-wrong. The
   * host makes the wrong one visible at a glance.
   */
  const supabaseHost = (() => {
    try {
      return process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).host : null;
    } catch {
      return 'invalid SUPABASE_URL';
    }
  })();
  logger.info('Identity verification ready', {
    provider: description.provider,
    project: description.project ?? null,
    authority: description.provider === 'firebase'
      ? 'securetoken.google.com/' + (description.project ?? '(no project set)')
      : supabaseHost,
  });
}

/**
 * The issuer and audience a token *claims*, without verifying it.
 *
 * Only ever used to improve an error message: if the browser signs in with
 * Firebase while this server is configured for Supabase (or the reverse), the
 * verification fails for a reason nothing to do with the token, and the operator
 * gets `KEY_SET_UNAVAILABLE — fetch failed` instead of the one line that names
 * the fix. Reading an unverified claim cannot authenticate anyone; `verifyUserToken`
 * still checks the signature before it returns a uid.
 */
function peekTokenClaims(token: string): { iss?: string; aud?: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as Record<string, unknown>;
    return {
      iss: typeof claims.iss === 'string' ? claims.iss : undefined,
      aud: typeof claims.aud === 'string' ? claims.aud : undefined,
    };
  } catch {
    return null;
  }
}

/** The Firebase project a token was minted for, from its (unverified) issuer. */
function firebaseProjectOf(token: string): string | null {
  const iss = peekTokenClaims(token)?.iss ?? '';
  return iss.match(/^https:\/\/securetoken\.google\.com\/([^/]+)$/)?.[1] ?? null;
}

/** The Supabase project ref a token was minted for, from its issuer. */
function supabaseRefOf(token: string): string | null {
  const iss = peekTokenClaims(token)?.iss ?? '';
  return iss.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co\/auth\/v1$/)?.[1] ?? null;
}

/**
 * Verify identity against a configured authority, never a caller-supplied userId.
 *
 * Throws `IdentityUnavailableError` when the authority could not be reached,
 * and a plain `Error` when the token itself is not acceptable. Callers must
 * treat both as "not verified"; only the status code differs.
 */
export async function verifyUserToken(token: string): Promise<string> {
  const { provider, ready, problem } = describeIdentityConfig();
  if (!ready) {
    // A configuration problem is not a bad token, but it is not a *transient*
    // outage either: retrying will not help until an operator changes a
    // variable. `IdentityUnavailableError` is still the honest class — nothing
    // about the token was checked — and the code names what to fix.
    const error = new IdentityUnavailableError(problem ?? 'Identity provider not configured');
    error.code = 'PROVIDER_MISCONFIGURED';
    throw error;
  }

  if (provider === 'firebase') {
    const project = process.env.FIREBASE_PROJECT_ID as string;
    const parts = token.split('.');
    if (parts.length !== 3) throw new IdentityTokenError('MALFORMED_TOKEN', 'Invalid token');
    let header: { alg?: unknown; kid?: unknown };
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    } catch {
      throw new IdentityTokenError('MALFORMED_TOKEN', 'Token header is not JSON');
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
      throw new IdentityTokenError('MALFORMED_TOKEN', 'Invalid algorithm');
    }
    if (!firebaseKeys || firebaseKeys.project !== project || firebaseKeys.expires < Date.now()) {
      const keys = await loadFirebaseKeys(project);
      firebaseKeys = { project, keys, fetchedAt: Date.now(), expires: Date.now() + JWK_TTL_MS };
    }
    const jwk = firebaseKeys.keys.find(key => key.kid === header.kid && key.kty === 'RSA');
    if (!jwk) {
      /*
       * The most common real cause: the token was minted by a *different*
       * Firebase project, so its signing key is not in this project's key set.
       * Saying "unknown key" instead of "invalid signature" is the difference
       * between a five-minute fix and a five-day outage.
       */
      throw new IdentityTokenError('UNKNOWN_KEY', 'No published key matches this token');
    }
    const signatureOk = verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url'),
    );
    if (!signatureOk) throw new IdentityTokenError('BAD_SIGNATURE', 'Invalid signature');

    let claims: Record<string, unknown>;
    try {
      claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    } catch {
      throw new IdentityTokenError('MALFORMED_TOKEN', 'Token payload is not JSON');
    }
    const now = Date.now() / 1000;
    /*
     * A token minted by Supabase is not a Firebase token whose audience happens
     * to be wrong — the server is pointed at the wrong authority. Say that,
     * because `PROJECT_MISMATCH` on `aud: authenticated` reads like a client bug
     * and sends everyone looking in the wrong place.
     */
    const foreignSupabase = supabaseRefOf(token);
    if (foreignSupabase) {
      const error = new IdentityUnavailableError(
        `This server verifies Firebase tokens, but the browser sent a Supabase token (project ${foreignSupabase}). ` +
        'Set USER_AUTH_PROVIDER=supabase with SUPABASE_URL/SUPABASE_ANON_KEY, or move the UI to Firebase.',
      );
      error.code = 'PROVIDER_MISMATCH';
      throw error;
    }
    /*
     * Project first: it is the mismatch that produces every other symptom, and
     * it is the one an operator can act on in ten seconds.
     */
    if (claims.aud !== project) {
      throw new IdentityTokenError(
        'PROJECT_MISMATCH',
        `Token audience ${String(claims.aud)} is not this server's project (${project})`,
      );
    }
    if (claims.iss !== `https://securetoken.google.com/${project}`) {
      throw new IdentityTokenError('ISSUER_MISMATCH', 'Token issuer is not this project');
    }
    if (typeof claims.exp !== 'number' || claims.exp <= now) {
      throw new IdentityTokenError('TOKEN_EXPIRED', 'Token has expired');
    }
    if ((typeof claims.iat === 'number' && claims.iat > now + 60)
      || (typeof claims.auth_time === 'number' && claims.auth_time > now + 60)) {
      throw new IdentityTokenError('TOKEN_NOT_YET_VALID', 'Token was issued in the future — check the server clock');
    }
    if (typeof claims.iat !== 'number' || typeof claims.auth_time !== 'number') {
      throw new IdentityTokenError('MALFORMED_TOKEN', 'Token is missing iat/auth_time');
    }
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) {
      throw new IdentityTokenError('MALFORMED_TOKEN', 'Token subject is missing or too long');
    }
    return claims.sub;
  }

  /*
   * The observed production failure, in one line: the operator set
   * FIREBASE_PROJECT_ID in the UI's dashboard only, `resolveProvider()` fell
   * back to Supabase, and every request logged
   * `KEY_SET_UNAVAILABLE — Identity provider fetch failed: fetch failed`
   * while the browser was signing in with Firebase. That message blames the
   * network and hid the real cause for days.
   *
   * The token says which authority minted it. Reading the (unverified) issuer
   * cannot authenticate anyone; it only lets this failure name itself.
   */
  const firebaseProject = firebaseProjectOf(token);
  if (firebaseProject) {
    const error = new IdentityUnavailableError(
      `This server verifies Supabase tokens, but the browser signs in with Firebase project ${firebaseProject}. ` +
      `Set USER_AUTH_PROVIDER=firebase and FIREBASE_PROJECT_ID=${firebaseProject} on the backend, then redeploy.`,
    );
    error.code = 'PROVIDER_MISMATCH';
    throw error;
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new IdentityUnavailableError('Identity provider not configured');
  let res: globalThis.Response;
  try {
    res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: key, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(JWK_TIMEOUT_MS),
    });
  } catch (error) {
    throw new IdentityUnavailableError(
      `Identity provider fetch failed: ${error instanceof Error ? error.message : 'network error'}`,
    );
  }
  // A 5xx from the provider says nothing about the token; a 401/403 does.
  if (res.status >= 500) throw new IdentityUnavailableError(`Identity provider returned ${res.status}`);
  if (!res.ok) {
    /*
     * This is where a Firebase token lands when the server is pointed at
     * Supabase. Say so, because the generic "invalid identity" hid exactly this
     * for days.
     */
    const description = describeIdentityConfig();
    if (description.project) {
      throw new IdentityTokenError(
        'PROJECT_MISMATCH',
        'Supabase rejected a token for the configured Firebase project — this server verifies with Supabase',
      );
    }
    throw new IdentityTokenError('NOT_A_USER_TOKEN', 'Invalid identity');
  }
  const user: any = await res.json();
  if (typeof user.id !== 'string' || !user.id || user.role === 'service_role') {
    throw new IdentityTokenError('NOT_A_USER_TOKEN', 'Invalid user');
  }
  return user.id;
}

export function userIdentityMiddleware(verifier = verifyUserToken) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.path === '/health' || req.path.startsWith('/health/')) { next(); return; }
    // Public knowledge from conversations is quarantined, including direct APIs.
    if (/^\/memory\/knowledge(?:\/|$)/.test(req.path)) {
      res.status(403).json({ error: 'SHARED_KNOWLEDGE_QUARANTINED' }); return;
    }
    const token = req.headers['x-user-token'];
    const claimed = [req.body?.userId, req.query?.userId].filter(value => value !== undefined);
    const privateRoute = /^\/(?:memory|documents)(?:\/|$)/.test(req.path);
    if (!token) {
      if (claimed.length || privateRoute) { res.status(401).json({ error: 'USER_AUTH_REQUIRED', message: 'Send a signed user ID/access token in X-User-Token. A shared API key is not a user identity.' }); return; }
      next(); return; // Stateless chat is allowed; no userId means no private memory.
    }
    if (typeof token !== 'string' || token.length > 16_384) { res.status(401).json({ error: 'INVALID_USER_TOKEN' }); return; }
    try {
      const uid = await verifier(token.replace(/^Bearer /i, ''));
      if (!uid || claimed.some(value => typeof value !== 'string' || value !== uid)) {
        res.status(403).json({ error: 'USER_ID_MISMATCH' }); return;
      }
      req.verifiedUserId = uid;
      next();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      const code = identityErrorCode(error);
      const outage = error instanceof IdentityUnavailableError;

      /*
       * A stateless feature must not go dark because identity could not be
       * checked.
       *
       * When the token cannot be verified — the parser is down, the key set is
       * unreachable, the token is stale — the honest thing to do with a public
       * request is to serve it with *no* identity, exactly as if the browser
       * had sent no token at all. Nothing private is read or written either
       * way, so this gives away no access; it only stops a failed sign-in check
       * from breaking chat. The client is told, through the response, that this
       * answer is anonymous.
       *
       * Two cases still fail closed, because "anonymous" is not a safe reading
       * of them:
       *   • private routes (`/memory`, `/documents`) are exactly what the token
       *     is for, and a silently anonymous answer would look like data loss;
       *   • a request that *claims* a userId is asking to act as someone. It
       *     cannot be honoured without proof, and it must not be quietly served
       *     as a different (anonymous) caller either.
       */
      if (!privateRoute && claimed.length === 0) {
        req.identityDegraded = outage ? 'unavailable' : 'invalid';
        req.identityCode = code;
        logger.warn('Identity not verified — serving the request anonymously', {
          path: req.originalUrl, requestId: req.requestId, code, reason,
          ...(code === 'PROJECT_MISMATCH' || code === 'PROVIDER_MISCONFIGURED' || code === 'PROVIDER_MISMATCH'
            ? { identity: describeIdentityConfig() }
            : {}),
        });
        next();
        return;
      }

      /*
       * An outage is not a bad session.
       *
       * Reporting "identity unavailable" as `401 INVALID_USER_TOKEN` is what
       * made a cold backend (whose signing-key fetch timed out) look like a
       * signed-out browser: the client refreshed its perfectly good token,
       * retried, was rejected again, and told the user to sign in. Verified
       * requests are still refused — `verifiedUserId` is never set on this
       * path — but the caller can retry instead of re-authenticating.
       */
      if (outage) {
        logger.warn('User identity unavailable — request refused, retry suggested', {
          path: req.originalUrl, requestId: req.requestId, reason,
        });
        res.setHeader('Retry-After', '1');
        res.status(503).json({
          error: 'IDENTITY_UNAVAILABLE',
          message: 'Sign-in could not be verified right now. Please retry — you do not need to sign in again.',
          retryable: true,
          requestId: req.requestId,
        });
        return;
      }
      // Logged without the token: the reason is enough to tell a bad signature
      // from an expired or mismatched claim, and a token in a log is a leak.
      logger.warn('User identity rejected', { path: req.originalUrl, requestId: req.requestId, code, reason });
      res.status(401).json({
        error: 'INVALID_USER_TOKEN',
        code,
        message: 'User identity could not be verified. No private data was accessed.',
      });
    }
  };
}

/** Repeat ownership checks after route params/multipart fields are parsed. */
export function requireOwnedUser(req: Request, res: Response): string | undefined {
  const uid = req.verifiedUserId;
  if (!uid) { res.status(401).json({ error: 'USER_AUTH_REQUIRED' }); return; }
  const claims = [req.params?.userId, req.body?.userId, req.query?.userId].filter(value => value !== undefined);
  if (claims.some(value => typeof value !== 'string' || value !== uid)) { res.status(403).json({ error: 'USER_ID_MISMATCH' }); return; }
  return uid;
}
